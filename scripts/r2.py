"""把安装包传到 Cloudflare R2（下载地址 https://dl.sacshark.com/<路径>）。

密钥放在用户目录的 .sacshark-r2.env（不在仓库里）：
  R2_ACCOUNT_ID= / R2_ACCESS_KEY_ID= / R2_SECRET_ACCESS_KEY= / R2_BUCKET=
用法：
  python scripts/r2.py ls [前缀]
  python scripts/r2.py put <本地文件> <R2路径>
  python scripts/r2.py app <打包后的 app 目录> <manifest.json> <win-x64|mac-arm64>   # 自动更新：传有变化的程序文件和清单
  python scripts/r2.py prune [--yes]   # 只留最近 5 个版本（安装包、清单、清单用到的程序文件）；不带 --yes 只列出要删的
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
        import json, re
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
            s3.upload_file(os.path.join(app_dir, *name.split('/')), bucket, key,
                           ExtraArgs={'ContentType': 'application/octet-stream', 'CacheControl': 'public, max-age=31536000, immutable'})
            new += 1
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
        mver = lambda k: re.match(r'^app/manifests/([\d.]+)(-[a-z0-9-]+)?\.json$', k)
        mans = sorted({mver(o['Key']).group(1) for o in objs if mver(o['Key'])}, key=vkey, reverse=True)
        keep_tags, keep_mans = set(tags[:keep_n]), set(mans[:keep_n])
        used = set()
        for o in objs:
            mm = mver(o['Key'])
            if mm and mm.group(1) in keep_mans:
                m = json.loads(s3.get_object(Bucket=bucket, Key=o['Key'])['Body'].read())
                used |= {f['sha256'] for f in m['files'].values()}
        drop = []
        for o in objs:
            k = o['Key']
            if k.startswith('releases/') and k.split('/')[1] not in keep_tags: drop.append(o)
            elif k.startswith('app/manifests/') and (not mver(k) or mver(k).group(1) not in keep_mans): drop.append(o)
            elif k.startswith('app/blobs/') and k[len('app/blobs/'):] not in used: drop.append(o)
        total = sum(o['Size'] for o in objs)
        print(f'共 {len(objs)} 个文件，{total/1e9:.2f} GB；保留版本 安装包{sorted(keep_tags, key=vkey)} 清单{sorted(keep_mans, key=vkey)}')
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
