FROM public.ecr.aws/lambda/python:3.12

COPY report_download_adv/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt -t "${LAMBDA_TASK_ROOT}"

COPY common_files/python/constants.py      ${LAMBDA_TASK_ROOT}/
COPY common_files/python/helper.py         ${LAMBDA_TASK_ROOT}/
COPY common_files/python/models.py         ${LAMBDA_TASK_ROOT}/
COPY common_files/python/adv_dp_helper.py  ${LAMBDA_TASK_ROOT}/
COPY common_files/python/helper_lambda.py  ${LAMBDA_TASK_ROOT}/
COPY report_download_adv/lambda_function.py ${LAMBDA_TASK_ROOT}/

CMD ["lambda_function.lambda_handler"]
