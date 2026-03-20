<?php


namespace app\components;


use PHPUnit\Framework\Error\Notice;
use SellingPartnerApi\Api\FeesV0Api;
use SellingPartnerApi\Api\NotificationsV1Api;
use SellingPartnerApi\Api\ProductPricingV0Api;
use SellingPartnerApi\ApiException;
use SellingPartnerApi\Model\FeesV0\FeesEstimateByIdRequest;
use SellingPartnerApi\Model\FeesV0\FeesEstimateRequest;
use SellingPartnerApi\Model\NotificationsV1\CreateDestinationRequest;
use SellingPartnerApi\Model\NotificationsV1\CreateSubscriptionRequest;
use SellingPartnerApi\Model\NotificationsV1\DestinationResourceSpecification;
use SellingPartnerApi\Model\NotificationsV1\EventFilter;
use SellingPartnerApi\Model\NotificationsV1\ProcessingDirective;
use SellingPartnerApi\Model\NotificationsV1\SqsResource;
use yii\base\Component;
use yii\helpers\Json;

class SpApiHelper extends Component
{
    public $logHelperObj;
    public function __construct()
    {
        $this->logHelperObj = (new LogHelper());

    }
    public function setSpCredential($spCredential)
    {

        if ($spCredential['region'] == 'eu-west-1') {
            $endPoint = \SellingPartnerApi\Endpoint::EU;
        } else if ($spCredential['region'] == 'us-east-1') {
            $endPoint = \SellingPartnerApi\Endpoint::NA;
        } else {
            $endPoint = \SellingPartnerApi\Endpoint::FE;
        }
        $config = new \SellingPartnerApi\Configuration([
            "lwaClientId" => $spCredential['client_id'],
            "lwaClientSecret" => $spCredential['client_secret'],
            "lwaRefreshToken" => $spCredential['refresh_token'],
            "awsAccessKeyId" => $spCredential['access_key'],
            "awsSecretAccessKey" => $spCredential['secret_key'],
            "endpoint" => $endPoint,  // or another endpoint from lib/Endpoints.php
            //"roleArn" => $spCredential['role_arn'],
        ]);
        return $config;
    }

    public function getProductDetails($config, $asin, $maketplaceId)
    {

        $apiInstance = new \SellingPartnerApi\Api\CatalogItemsV0Api($config);
        try {
            $result = $apiInstance->getCatalogItem($maketplaceId, $asin);
            return $result->getPayload();
        } catch (ApiException $e) {
            return json::decode($e->getResponseBody(), true);
        }
    }

    public function getCompetitivePricing($config, $maketplaceId, $asins)
    {

        $apiInstance = new \SellingPartnerApi\Api\ProductPricingV0Api($config);
        try {
            $result = $apiInstance->getCompetitivePricing($maketplaceId, 'Asin', $asins);
            return $result->getPayload();
        } catch (\Exception $e) {
            echo 'Exception when calling ProductPricingV0Api->getCompetitivePricing: ', $e->getMessage(), PHP_EOL;
        }
    }

    public function getProductCategory($config, $asin, $maketplaceId)
    {

        $apiInstance = new \SellingPartnerApi\Api\CatalogItemsV0Api($config);
        try {
            $result = $apiInstance->listCatalogCategories($maketplaceId, $asin);
            return $result->getPayload();
        } catch (\Exception $e) {
            echo 'Exception when calling CatalogItemsV0Api->listCatalogCategories: ', $e->getMessage(), PHP_EOL;
        }
    }

    public function feesEstimateForASIN($config, $asin, $feesParams)
    {

        $apiInstance = new FeesV0Api($config);
        $marketplaceId = $feesParams['marketplaceId'];
        $isAmazonSeller = $feesParams['isFBA'];
        $currency = $feesParams['currency'];
        $price = $feesParams['itemPrice'];

        $body = new \SellingPartnerApi\Model\FeesV0\GetMyFeesEstimateRequest();

        $priceToEstimateFees = new \SellingPartnerApi\Model\FeesV0\PriceToEstimateFees();
        $moneyType = new \SellingPartnerApi\Model\FeesV0\MoneyType();
        $moneyType->setCurrencyCode($currency);
        $moneyType->setAmount($price);
        $priceToEstimateFees->setListingPrice($moneyType);


        $feesEstimatedRequest = new FeesEstimateRequest();
        $feesEstimatedRequest->setMarketplaceId($marketplaceId);
        $feesEstimatedRequest->setIsAmazonFulfilled($isAmazonSeller);
        $feesEstimatedRequest->setIdentifier('GetFees_Request_' . time());
        $feesEstimatedRequest->setPriceToEstimateFees($priceToEstimateFees);
        $body->setFeesEstimateRequest($feesEstimatedRequest);

        try {
            $listingPirce = $feeData = [];
            $totalFeesEstimate = 0;

            $result = $apiInstance->getMyFeesEstimateForASIN($asin, $body);
            $payload = $result->getPayload();
            if (!empty($payload)) {
                $feesEstimateResult = $payload->getFeesEstimateResult();
                if ($feesEstimateResult->getFeesEstimate()) {
                    $listingPirce = $feesEstimateResult->getFeesEstimateIdentifier()->getPriceToEstimateFees()->getListingPrice()->getAmount();
                    $totalFeesEstimate = $feesEstimateResult->getFeesEstimate()->getTotalFeesEstimate()->getAmount();
                    $feeDetailList = $feesEstimateResult->getFeesEstimate()->getFeeDetailList();
                    $feesEstimateResult->getFeesEstimate()->getTotalFeesEstimate();
                    foreach ($feeDetailList as $feeDetail) {
                        $feeType = $feeDetail->getFeeType();
                        $finalFee = $feeDetail->getFinalFee()->getAmount();
                        $feeData[$feeType] = $finalFee;
                    }
                }

            }

            $allFees = ['listingPirce' => $listingPirce, 'totalFeesEstimate' => $totalFeesEstimate] + $feeData;
            return $allFees;

        } catch (Exception $e) {
            echo 'Exception when calling FeesV0Api->getMyFeesEstimateForASIN: ', $e->getMessage(), PHP_EOL;
        }
    }

    public function getItemOffers($config, $asin, $itemCondition, $customerType, $marketplaceId)
    {
        $apiInstance = new ProductPricingV0Api($config);
        try {
            $result = $apiInstance->getItemOffers($marketplaceId, $itemCondition, $asin, $customerType);
            return $result->getPayload();
        } catch (Exception $e) {
            echo 'Exception when calling ProductPricingV0Api->getItemOffers: ', $e->getMessage(), PHP_EOL;
        }

    }

    /**
     * create notification destination
     * @param $config
     * @param $sqsArn
     * @param $destinationName
     * @return array|false|\SellingPartnerApi\Model\NotificationsV1\CreateDestinationResponse
     * @throws \yii\db\Exception
     * @author GAMITG
     */
    public function createNotificationDestination($config, $sqsArn, $destinationName)
    {
        try {
            $notificationApi = new NotificationsV1Api($config);
            $createDestinationRequest = new CreateDestinationRequest();
            $resourceSpecification = new DestinationResourceSpecification();
            $resourceSpecification->setSqs(new SqsResource(['arn' => $sqsArn]));
            $createDestinationRequest->setResourceSpecification($resourceSpecification);
            $createDestinationRequest->setName($destinationName);
            $payload = $notificationApi->createDestination($createDestinationRequest)->getPayload();
            return [
                'name' => $payload->getName(),
                'destination_id' => $payload->getDestinationId(),
                'sqs_arn' => $payload->getResource()->getSqs()->getArn()
            ];
        } catch (ApiException $e) {
            echo $logMsg = 'Something went wrong while creating destination Error: ' . $e->getMessage();
            $this->logHelperObj->adminSystemLog(1,'Create Notification Destination', 'Notification API', $e->getCode(), $e);
            return false;
        } catch (\Exception $e) {
            echo $logMsg = 'Something went wrong while creating destination Error: ' . $e->getMessage();
            $this->logHelperObj->adminSystemLog(1,'Create Notification Destination', 'Notification API', $e->getCode(), $e);
            return false;
        }
    }

    /**
     * get notification destination data
     * @param $config
     * @param $destinationId
     * @return array|false
     * @throws \yii\db\Exception
     * @author GAMITG
     */
    public function getNotificationDestination($config, $destinationId)
    {
        try {
            $notificationApi = new NotificationsV1Api($config);
            $payload = $notificationApi->getDestination($destinationId)->getPayload();
            return [
                'name' => $payload->getName(),
                'destination_id' => $payload->getDestinationId(),
                'sqs_arn' => $payload->getResource()->getSqs()->getArn()
            ];
        } catch (ApiException $e) {
            echo $logMsg = 'Something went wrong while get destination Error: ' . $e->getMessage();
            $this->logHelperObj->systemLog($logMsg, ERROR_LOG, null, $e);
            return false;
        } catch (\Exception $e) {
            echo $logMsg = 'Something went wrong while get destination Error: ' . $e->getMessage();
            $this->logHelperObj->systemLog($logMsg, ERROR_LOG, null, $e);
            return false;
        }
    }

    /**
     * get notification destination list
     * @param $config
     * @return array|false
     * @throws \yii\db\Exception
     * @author GAMITG
     */
    public function getNotificationDestinationList($config)
    {
        try {
            $notificationList = [];
            $notificationApi = new NotificationsV1Api($config);
            $destinations = $notificationApi->getDestinations()->getPayload();
            foreach ($destinations as $destination) {
                $notificationList[] = [
                    'name' => $destination->getName(),
                    'destination_id' => $destination->getDestinationId(),
                    'sqs_arn' => $destination->getResource()->getSqs()->getArn()
                ];
            }
            return $notificationList;
        } catch (ApiException $e) {
            echo $logMsg = 'Something went wrong while get destination list Error: ' . $e->getMessage();
            $this->logHelperObj->systemLog($logMsg, ERROR_LOG, null, $e);
            return false;
        } catch (\Exception $e) {
            echo $logMsg = 'Something went wrong while get destination list Error: ' . $e->getMessage();
            $this->logHelperObj->systemLog($logMsg, ERROR_LOG, null, $e);
            return false;
        }
    }

    /**
     * get notification subscription list
     * @param $config
     * @param $notificationType
     * @return array|false
     * @throws \yii\db\Exception
     * @author GAMITG
     */
    public function getNotificationSubscriptionList($config, $notificationType)
    {
        try {
            $subscriptionList = [];
            $notificationApi = new NotificationsV1Api($config);
            $subscriptions = $notificationApi->getSubscription($notificationType)->getPayload();
            foreach ($subscriptions as $subscription) {
                $subscriptionList[] = [
                    'subscription_id' => $subscription->getSubscriptionId(),
                    'destination_id' => $subscription->getDestinationId(),
                    'payload_version' => $subscription->getPayloadVersion(),
                    'processing_directive' => $subscription->getProcessingDirective()
                ];
            }
            return $subscriptionList;
        } catch (ApiException $e) {
            echo $logMsg = 'Something went wrong while get subscription list Error: ' . $e->getMessage();
            $this->logHelperObj->systemLog($logMsg, ERROR_LOG, null, $e);
            return false;
        } catch (\Exception $e) {
            echo $logMsg = 'Something went wrong while get subscription list Error: ' . $e->getMessage();
            $this->logHelperObj->systemLog($logMsg, ERROR_LOG, null, $e);
            return false;
        }
    }

    /**
     * get notification subscription data by id
     * @param $config
     * @param $notificationType
     * @param $subscriptionId
     * @return array|false
     * @throws \yii\db\Exception
     */
    public function getNotificationSubscription($config, $notificationType, $subscriptionId)
    {
        try {
            $notificationApi = new NotificationsV1Api($config);
            $subscription = $notificationApi->getSubscriptionById($subscriptionId, $notificationType)->getPayload();
            return [
                'subscription_id' => $subscription->getSubscriptionId(),
                'destination_id' => $subscription->getDestinationId(),
                'payload_version' => $subscription->getPayloadVersion(),
                'processing_directive' => $subscription->getProcessingDirective()
            ];
        } catch (ApiException $e) {
            echo $logMsg = 'Something went wrong while get subscription data Error: ' . $e->getMessage();
            $this->logHelperObj->systemLog($logMsg, ERROR_LOG, null, $e);
            return false;
        } catch (\Exception $e) {
            echo $logMsg = 'Something went wrong while get subscription data Error: ' . $e->getMessage();
            $this->logHelperObj->systemLog($logMsg, ERROR_LOG, null, $e);
            return false;
        }
    }

    /**
     * create notification subscription
     * @param $config
     * @param $notificationType
     * @param $destinationId
     * @param $payloadVersion
     * @return array|false
     * @throws \yii\db\Exception
     * @author GAMITG
     */
    public function createNotificationSubscription($config, $notificationType, $destinationId, $payloadVersion = '1.0', $type = null, $marketplaceId = null)
    {
        try {
            $notificationApi = new NotificationsV1Api($config);

            $createSubscriptionRequest = new CreateSubscriptionRequest();
            $processingDirective = new ProcessingDirective();
            $eventFilter = new EventFilter();
            //$eventFilter->setMarketplaceIds([$marketplaceId]);
            if(!empty($type) && $type == 'offer') {
                $eventFilter->setEventFilterType($notificationType);
            }
            $processingDirective->setEventFilter($eventFilter);
            $createSubscriptionRequest->setDestinationId($destinationId);
            //$createSubscriptionRequest->setProcessingDirective($destinationId);
            if(!empty($type) && $type == 'offer') {
                $createSubscriptionRequest->setProcessingDirective($processingDirective);
            }
            $createSubscriptionRequest->setPayloadVersion($payloadVersion);
            $payload = $notificationApi->createSubscription($notificationType, $createSubscriptionRequest)->getPayload();
            return [
                'subscription_id' => $payload->getSubscriptionId(),
                'destination_id' => $payload->getDestinationId(),
                'payload_version' => $payload->getPayloadVersion(),
                'processing_directive' => $payload->getProcessingDirective()
            ];
        } catch (ApiException $e) {
            echo $logMsg = 'Something went wrong while create subscription Error: ' . $e->getMessage();
            $this->logHelperObj->adminSystemLog(1,'Create Notification Subscription', 'Notification API', $e->getCode(), $e);

            return false;
        } catch (\Exception $e) {
            echo $logMsg = 'Something went wrong while create subscription Error: ' . $e->getMessage();
            $this->logHelperObj->adminSystemLog(1,'Create Notification Subscription', 'Notification API', $e->getCode(), $e);

            return false;
        }
    }

    public function deleteSubscriptionById($config, $subcriptionId,$notificationType)
    {
        try {
            $notificationApi = new NotificationsV1Api($config);
            $payload = $notificationApi->deleteSubscriptionById($subcriptionId,$notificationType);
            print_r($payload);


        } catch (ApiException $e) {
            echo $logMsg = 'Something went wrong while delete subscription Error: ' . $e->getMessage();
            $this->logHelperObj->adminSystemLog(1,'Delete Notification Subscription', 'Notification API', $e->getCode(), $e);

            return false;
        } catch (\Exception $e) {
            echo $logMsg = 'Something went wrong while delete subscription Error: ' . $e->getMessage();
            $this->logHelperObj->adminSystemLog(1,'Delete Notification Subscription', 'Notification API', $e->getCode(), $e);

            return false;
        }
    }

    public function getProductSearchItems($config, $asin, $maketplaceId, $type = 'ASIN')
    {
        $apiInstance = new \SellingPartnerApi\Api\CatalogItemsV20220401Api($config);
        try {
            $result = $apiInstance->searchCatalogItems($maketplaceId, $asin, $type, ['attributes','images','summaries','productTypes']);
            return $result->getItems();
        } catch (ApiException $e) {
            return json::decode($e->getResponseBody(), true);
        }
    }

    public function getInventoryDataBySku($config, $granularityType = 'Marketplace', $granularityId, $maketplaceIds = [], $skus = [])
    {
        $apiInstance = new \SellingPartnerApi\Api\FbaInventoryV1Api($config);
        try {
            $result = $apiInstance->getInventorySummaries($granularityType, $granularityId, $maketplaceIds, 'true', null, $skus);
            return $result->getPayload();
        } catch (\Exception $e) {
            echo 'Exception when calling FbaInventoryV1Api->getInventorySummaries: ', $e->getMessage(), PHP_EOL;
        }
    }

    public function getProductPrice($config, $asin, $itemType, $marketplaceId)
    {
        $apiInstance = new ProductPricingV0Api($config);
        try {
            $result = $apiInstance->getPricing($marketplaceId, $itemType, $asin, null, null, null);
            return $result->getPayload();
        } catch (ApiException $e) {
            return json::decode($e->getResponseBody(), true);
        }

    }

    public function getOrderTracking($config, $trackingId, $carrierId)
    {
        $apiInstance = new \SellingPartnerApi\Api\ShippingV2Api($config);
        try {
            $result = $apiInstance->getTracking($trackingId, $carrierId);
            return $result->getPayload();
        } catch (ApiException $e) {
            return json::decode($e->getResponseBody(), true);
        }

    }

    public function getFinancesData($config)
    {
        $apiInstance = new \SellingPartnerApi\Api\FinancesV0Api($config);
        try {
            $result = $apiInstance->listFinancialEvents(100, '2024-03-16T00:00:00', '2024-03-16T23:59:59');
            return $result->getPayload();
        } catch (ApiException $e) {
            return json::decode($e->getResponseBody(), true);
        }
    }

    public function getOrdersDataByOrderId($config)
    {
        $apiInstance = new \SellingPartnerApi\Api\OrdersV0Api($config);
        try {
            $result = $apiInstance->getOrder("306-6277362-9085962");
            return $result->getPayload();
        } catch (ApiException $e) {
            return json::decode($e->getResponseBody(), true);
        }
    }

    public function getOrdersData($config)
    {
        $apiInstance = new \SellingPartnerApi\Api\OrdersV0Api($config);
        try {
            $result = $apiInstance->getOrders(["A1RKKUPIHCS9HS"], "2023-06-01T00:00:00", "2023-06-10T23:59:59");
            return $result->getPayload();
        } catch (ApiException $e) {
            return json::decode($e->getResponseBody(), true);
        }
    }

}