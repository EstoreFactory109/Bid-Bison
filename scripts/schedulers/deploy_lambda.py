"""
Deploy updated report_download_adv Lambda to AWS.

This script:
1. Downloads the current Lambda deployment package from AWS
2. Replaces the Python source files with the updated local versions
3. Re-uploads the patched package

Run on the Linux server where Python and boto3 are available:
    python deploy_lambda.py
"""
import io
import os
import sys
import urllib.request
import zipfile

import boto3
from botocore.config import Config
from dotenv import load_dotenv

# Load .env from the schedulers directory (same folder as this script)
_env_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), '.env')
load_dotenv(_env_path)

FUNCTION_NAME = 'report_download_adv'

# Source file mappings: archive_name -> local_path (relative to this script)
SOURCE_FILES = {
    'lambda_function.py': '../report download/report_download_adv/lambda_function.py',
    'constants.py':       '../report download/common_files/python/constants.py',
    'helper.py':          '../report download/common_files/python/helper.py',
    'models.py':          '../report download/common_files/python/models.py',
    'adv_dp_helper.py':   '../report download/common_files/python/adv_dp_helper.py',
    'helper_lambda.py':   '../report download/common_files/python/helper_lambda.py',
}

script_dir = os.path.dirname(os.path.abspath(__file__))


def resolve(rel):
    return os.path.normpath(os.path.join(script_dir, rel))


def main():
    lambda_client = boto3.client(
        'lambda',
        aws_access_key_id=os.environ['AWS_ACCESS_KEY'],
        aws_secret_access_key=os.environ['AWS_SECRET_KEY'],
        region_name=os.environ['REGION_NAME'],
        config=Config(read_timeout=120),
    )

    # Step 1: download current deployment package
    print(f"Fetching current Lambda package for '{FUNCTION_NAME}'...")
    func_info = lambda_client.get_function(FunctionName=FUNCTION_NAME)
    code_url = func_info['Code']['Location']
    with urllib.request.urlopen(code_url) as resp:
        existing_zip_bytes = resp.read()
    print(f"  Downloaded {len(existing_zip_bytes):,} bytes")

    # Step 2: inspect and report what's in the current package
    with zipfile.ZipFile(io.BytesIO(existing_zip_bytes)) as existing_zip:
        names = existing_zip.namelist()
    print(f"  Current package contains {len(names)} files")
    source_names = set(SOURCE_FILES.keys())
    bundled = [n for n in names if not n.endswith('/') and n not in source_names]
    if bundled:
        print(f"  Bundled dependencies detected ({len(bundled)} non-source files) — they will be preserved")
    else:
        print("  No bundled dependencies found (likely uses Lambda layers)")

    # Step 3: verify local source files exist
    missing = []
    for archive_name, rel_path in SOURCE_FILES.items():
        local = resolve(rel_path)
        if not os.path.exists(local):
            missing.append(f"  {archive_name} -> {local}")
    if missing:
        print("ERROR: local source files not found:")
        for m in missing:
            print(m)
        sys.exit(1)

    # Step 4: build new package — preserve all existing files, replace source files
    print("Building patched package...")
    output_buffer = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(existing_zip_bytes)) as existing_zip:
        with zipfile.ZipFile(output_buffer, 'w', zipfile.ZIP_DEFLATED) as new_zip:
            # Copy everything except the files we're replacing
            for name in existing_zip.namelist():
                if name not in source_names:
                    new_zip.writestr(name, existing_zip.read(name))

            # Add updated source files
            for archive_name, rel_path in SOURCE_FILES.items():
                local = resolve(rel_path)
                if os.path.exists(local):
                    with open(local, 'rb') as f:
                        new_zip.writestr(archive_name, f.read())
                    print(f"  + {archive_name}")

    new_zip_bytes = output_buffer.getvalue()
    print(f"  Patched package size: {len(new_zip_bytes):,} bytes")

    # Step 5: deploy
    print(f"Uploading to Lambda '{FUNCTION_NAME}'...")
    lambda_client.update_function_code(
        FunctionName=FUNCTION_NAME,
        ZipFile=new_zip_bytes,
    )
    print("Done! Lambda updated successfully.")
    print()
    print("The following fixes are now live:")
    print("  1. Empty report_id: Lambda will now CREATE the report first, save report_id,")
    print("     and set the event back to PENDING. The scheduler will re-dispatch it.")
    print("  2. PENDING location: Lambda no longer crashes when a report is still processing.")
    print("     It sets the event back to PENDING for the scheduler to retry.")


if __name__ == '__main__':
    main()
