import os
import boto3
import json
import traceback
import copy as cp
from retry import retry
from time import sleep
from botocore.config import Config
from db_operations import get_user_db, insert_error_logs

CHUNK_SIZE = 20

@retry(tries=3, delay=3)
def call_lambda_function(payload, function_name):

    config = Config(read_timeout=900)
    print("Call lambda function | Setup Config done")

    lambda_client = boto3.client(
        'lambda',
        aws_access_key_id=os.environ['AWS_ACCESS_KEY'],
        aws_secret_access_key=os.environ['AWS_SECRET_KEY'],
        region_name=os.environ['REGION_NAME'],
        config=config
    )
    print("Call lambda function | Lambda Function object created")

    lambda_client.invoke(
        FunctionName=function_name,
        InvocationType='Event',
        Payload=json.dumps(payload)
    )
    print("Call lambda function | Lambda Function Triggered.")


def lambda_handler(event, context):
    user_id = ""
    seller_name = ""
    email = ""
    try:
        print(f"Lambda handler | Start getting client db")
        u_id = event.get("user_id", "")
        user_db_details = get_user_db(users=u_id) if u_id else get_user_db()
        print(f"Lambda handler | End getting client db")

        print("Lambda handler | Start create users list with db details")
        for idx in range(0, len(user_db_details), CHUNK_SIZE):
            user_list = []
            for user_db_detail in user_db_details[idx : idx + CHUNK_SIZE]:
            
                user_id = user_db_detail.get("id")
                seller_name = user_db_detail.get("seller_name")
                email = user_db_detail.get("email")
                print(f"Lambda handler | User Id: {user_id}")
                
                print("Lambda handler | Start preparing database details")
                user = {
                    "user_id" : user_db_detail.get("id"),
                    "id" : user_db_detail.get("id"),
                    "db_name" : user_db_detail.get("db_name"),
                    "email" : user_db_detail.get("email"),
                    "seller_name" : user_db_detail.get("seller_name"),
                    "host": os.environ.get("host"),
                    "user": os.environ.get("user"),
                    "db_password": os.environ.get("password"),
                    "timezones": json.loads(user_db_detail.get("timezones", "[]")) 
                }
                print("Lambda handler | End preparing database details")
                
                user_list.append(
                    cp.deepcopy(user)
                )
            print("Lambda handler | End create users list with db details")
            lambda_payload = {"users": user_list}
            call_lambda_function(lambda_payload, "process_adv_logs")
            print(f"Lambda handler | Called lambda function")
            sleep(10)

    except Exception as error:
        print(f"Lambda handler | Error: {error}")
        traceback.print_exc()
        insert_error_logs(
            user_id=user_id,
            event_name="Process Users ADV",
            event_type="Process Users ADV",
            error_code=500,
            seller_name=seller_name,
            email=email,
            url="Lambda Function: process_users_adv -> lambda_function.py -> lambda_handler",
            error_message= "Error occurred while processing users",
            error_data=traceback.format_exc().replace("'", "").replace('"', "")
            )
