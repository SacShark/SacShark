"""把安装包传到 Cloudflare R2（下载地址 https://dl.sacshark.com/<路径>）。

密钥放在用户目录的 .sacshark-r2.env（不在仓库里）：
  R2_ACCOUNT_ID= / R2_ACCESS_KEY_ID= / R2_SECRET_ACCESS_KEY= / R2_BUCKET=
用法：
  python scripts/r2.py ls [前缀]
  python scripts/r2.py put <本地文件> <R2路径>
  python scripts/r2.py app <打包后的 app 目录> <manifest.json> <win-x64|mac-arm64> [压缩文件目录]   # 自动更新：传有变化的程序文件、依赖（.br）和清单
  python scripts/r2.py prune [--yes]   # 完整安装包只留最近 5 个版本；文件清单和程序文件全部保留（很小）。不带 --yes 只列出要删的
"""
import os, sys, mimetypes

def client():
    import boto3
    from botocore.config import Config
    env = {}
    with open(os.path.expanduser('~/.sacshark-r2.env'), encoding='utf-8-sig') as f:
        for line in f:
            if '=' in line:
                k, v = line.split('=', 1)
                env[k.strip()] = v.strip()
    s3 = boto3.client('s3', endpoint_url=f"https://{env['R2_ACCOUNT_ID']}.r2.cloudflarestorage.com",
                      aws_access_key_id=env['R2_ACCESS_KEY_ID'], aws_secret_access_key=env['R2_SECRET_ACCESS_KEY'],
                      region_name='auto', config=Config(retries={'max_attempts': 5}))
    return s3, env['R2_BUCKET']

def main():
    s3, bucket = client()
    cmd = sys.argv[1] if len(sys.argv) > 1 else 'ls'
    if cmd == 'ls':
        r = s3.list_objects_v2(Bucket=bucket, Prefix=sys.argv[2] if len(sys.argv) > 2 else '')
        for o in r.get('Contents', []):
            print(o['Key'], o['Size'])
        print('共', r.get('KeyCount', 0), '个')
    elif cmd == 'put':
        src, key = sys.argv[2], sys.argv[3]
        ctype = mimetypes.guess_type(key)[0] or ('application/x-apple-diskimage' if key.endswith('.dmg') else 'application/octet-stream')
        # 每个版本的文件路径带版本号、内容不再变，可以长期缓存
        s3.upload_file(src, bucket, key, ExtraArgs={'ContentType': ctype, 'CacheControl': 'public, max-age=31536000, immutable'})
        h = s3.head_object(Bucket=bucket, Key=key)
        print('已上传', key, h['ContentLength'], '字节')
    elif cmd == 'app':
        import json, re, hashlib
        from botocore.exceptions import ClientError
        app_dir, man_path, plat = sys.argv[2], sys.argv[3], sys.argv[4]
        assert re.fullmatch(r'(win|mac|linux)-(x64|arm64)', plat), plat
        man = json.load(open(man_path, encoding='utf-8'))
        new = 0
        for name, f in man['files'].items():
            key = 'app/blobs/' + f['sha256']
            try:
                s3.head_object(Bucket=bucket, Key=key); continue   # 内容一样的文件以前传过
            except ClientError:
                pass
            src = os.path.join(app_dir, *name.split('/'))
            if hashlib.sha256(open(src, 'rb').read()).hexdigest() != f['sha256']:
                sys.exit(f'{name} 的内容和清单不一致，没有上传（清单要用同一个打包目录生成）')
            s3.upload_file(src, bucket, key,
                           ExtraArgs={'ContentType': 'application/octet-stream', 'CacheControl': 'public, max-age=31536000, immutable'})
            new += 1
        # 第三方依赖：清单里有 br 的传压缩过的 <sha256>.br（app-manifest.cjs 压好放在压缩文件目录里）
        deps, dnew, dsize = man.get('deps') or {}, 0, 0
        br_dir = sys.argv[5] if len(sys.argv) > 5 else ''
        have = set()
        if deps:
            for page in s3.get_paginator('list_objects_v2').paginate(Bucket=bucket, Prefix='app/blobs/'):
                have |= {o['Key'] for o in page.get('Contents', [])}
        for name, f in deps.items():
            key = f"app/blobs/{f['sha256']}.br"
            if key in have: continue
            src = os.path.join(br_dir, f['sha256'] + '.br')
            if not br_dir or os.path.getsize(src) != f['br']: sys.exit(f'{name} 的压缩文件不对或没有给压缩文件目录')
            s3.upload_file(src, bucket, key,
                           ExtraArgs={'ContentType': 'application/octet-stream', 'CacheControl': 'public, max-age=31536000, immutable'})
            have.add(key); dnew += 1; dsize += f['br']
        if deps: print(f'依赖 {len(deps)} 个文件，新传 {dnew} 个，{dsize/1e6:.1f} MB')
        key = f"app/manifests/{man['version']}-{plat}.json"
        s3.upload_file(man_path, bucket, key, ExtraArgs={'ContentType': 'application/json', 'CacheControl': 'public, max-age=300'})
        print(f"清单 {key}：{len(man['files'])} 个文件，新传 {new} 个；compat={man['compat']}")
    elif cmd == 'prune':
        import json, re
        keep_n = 5
        objs = []
        for page in s3.get_paginator('list_objects_v2').paginate(Bucket=bucket):
            objs += page.get('Contents', [])
        vkey = lambda v: [int(x) for x in re.findall(r'\d+', v.split('-')[0])]
        tags = sorted({o['Key'].split('/')[1] for o in objs if re.match(r'^releases/v[\d.]+/', o['Key'])}, key=vkey, reverse=True)
        keep_tags = set(tags[:keep_n])
        drop = [o for o in objs if o['Key'].startswith('releases/') and o['Key'].split('/')[1] not in keep_tags]
        total = sum(o['Size'] for o in objs)
        print(f'共 {len(objs)} 个文件，{total/1e9:.2f} GB；保留安装包的版本 {sorted(keep_tags, key=vkey)}（文件清单和程序文件全部保留）')
        print(f'要删 {len(drop)} 个，{sum(o["Size"] for o in drop)/1e9:.2f} GB')
        for o in drop[:20]: print('  ', o['Key'], o['Size'])
        if drop and '--yes' in sys.argv:
            for i in range(0, len(drop), 1000):
                s3.delete_objects(Bucket=bucket, Delete={'Objects': [{'Key': o['Key']} for o in drop[i:i+1000]]})
            print('已删除')
    else:
        sys.exit('未知命令：' + cmd)

if __name__ == '__main__':
    main()
