FROM public.ecr.aws/lambda/python:3.12

COPY report_request/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt -t "${LAMBDA_TASK_ROOT}"

COPY common_files/python/constants.py     ${LAMBDA_TASK_ROOT}/
COPY common_files/python/helper_lambda.py ${LAMBDA_TASK_ROOT}/
COPY report_request/lambda_function.py    ${LAMBDA_TASK_ROOT}/

CMD ["lambda_function.lambda_handler"]
