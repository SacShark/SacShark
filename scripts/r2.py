"""把安装包传到 Cloudflare R2（下载地址 https://dl.sacshark.com/<路径>）。

密钥放在用户目录的 .sacshark-r2.env（不在仓库里）：
  R2_ACCOUNT_ID= / R2_ACCESS_KEY_ID= / R2_SECRET_ACCESS_KEY= / R2_BUCKET=
用法：
  python scripts/r2.py ls [前缀]
  python scripts/r2.py put <本地文件> <R2路径>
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
    else:
        sys.exit('未知命令：' + cmd)

if __name__ == '__main__':
    main()
