<?php


namespace app\components;


use Aws\Lambda\Exception\LambdaException;
use yii\base\Component;
use Aws\Lambda\LambdaClient;
use yii\helpers\Json;


class AwsHelper extends Component
{

    public $logHelperObj, $commonHelperObj;

    public function __construct($config = [])
    {
        $this->logHelperObj = (new LogHelper());
        $this->commonHelperObj = (new CommonHelper());
        parent::__construct($config);
    }
    public function getClient()
    {
        $client = LambdaClient::factory([
            'version' => 'latest',
            'region' => AWS_REGION,
            'suppress_php_deprecation_warning' => true,
            'credentials' => [
                'key' => AWS_IAM_ACCESS_KEY,
                'secret' => AWS_IAM_SECRET_KEY,
            ]
        ]);


        return $client;
    }

    public function callLambda($arg = [])
    {

        try {
            $client = $this->getClient();
            $payLoad = Json::encode($arg);
            $result = $client->invoke([
                // The name your created Lamda function
                'FunctionName' => 'report_request',
                'InvocationType' => 'RequestResponse',
                'Payload' => $payLoad
            ]);
            if (isset($result['Payload'])) {
                $content = $result['Payload']->getContents();
                $contentData = Json::decode($content);
                if (isset($contentData['statusCode']) &&  $contentData['statusCode'] == '200') {
                    return true;
                }
            } else {
                return false;
            }

        } catch (LambdaException $e) {
            $this->logHelperObj->adminSystemLog($arg['user_id'], 'Call Lambda function', "Error", $e->getCode(), $e);
        }
    }

    public function callLambdaSyncData($arg = [], $functionName = 'sync-data-bb')
    {

        try {
            $client = $this->getClient();
            $payLoad = Json::encode($arg);
            $result = $client->invoke([
                // The name your created Lamda function
                'FunctionName' => $functionName,
                'InvocationType' => 'RequestResponse',
                'Payload' => $payLoad
            ]);
            if (isset($result['Payload'])) {
                $content = $result['Payload']->getContents();
                $contentData = Json::decode($content);
                if (isset($contentData['statusCode']) &&  $contentData['statusCode'] == '200') {
                    return true;
                }
            } else {
                return false;
            }

        } catch (LambdaException $e) {
            $this->logHelperObj->adminSystemLog($arg['user_id'], 'Call Lambda function sync data bb', "Error", $e->getCode(), $e);
        }
    }

    public function callKeepaLambda($arg = [], $eventName = 'product_search')
    {

        try {
            $client = $this->getClient();
            $payLoad = Json::encode($arg);
            $result = $client->invoke([
                // The name your created Lamda function
                'FunctionName' => $eventName,
                'InvocationType' => 'Event',
                'Payload' => $payLoad
            ]);
            if (isset($result['Payload'])) {
                $content = $result['Payload']->getContents();
                $contentData = Json::decode($content);
                if (isset($contentData['statusCode']) &&  $contentData['statusCode'] == '202') {
                    return true;
                }
            } else {
                return false;
            }

        } catch (LambdaException $e) {
            $this->logHelperObj->adminSystemLog(1, 'Keepa Call Lambda function', "Error", $e->getCode(), $e);
        }
    }
}