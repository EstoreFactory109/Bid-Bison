<?php

namespace app\components\response;

use yii\base\Component;
use yii\helpers\ArrayHelper;


class ApiResponse extends Component
{
    const SUCCESS_CODE = '200';
    const ERROR_CODE = '500';
    const BAD_REQUEST_CODE = '400';
    const UNAUTHORIZED_CODE = '401';
    const NOT_FOUND_CODE = '404';
    const VALIDATION_ERROR = '422';

    /**
     * Get Response in Json format
     * @param null $code Response Status Code
     * @param bool $status Success `Status` true or `false`
     * @param null $message Response Message String/Text
     * @param array $data Response Return Data
     * @param array $errorDetail Validation Error Data
     * @param \Exception $e Error Exception Data
     * @return array
     */
    public static function getJson($code = null, $status = false, $message = null, $data = [], $errorDetail = [], $e = null)
    {
        $response = [
            'code' => $code,
            'status' => $status,
            'message' => $message,
            'data' => $data,
            'error' => $errorDetail
        ];

        if($e) {
            $response = ArrayHelper::merge($response, ['error_data' => ['error' => $e->getMessage(), 'file' => $e->getFile()]]);
        }
        return $response;
    }
}