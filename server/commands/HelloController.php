<?php
/**
 * @link https://www.yiiframework.com/
 * @copyright Copyright (c) 2008 Yii Software LLC
 * @license https://www.yiiframework.com/license/
 */

namespace app\commands;

use SellingPartnerApi\Api\SellersV1Api;
use yii\console\Controller;
use yii\console\ExitCode;

/**
 * This command echoes the first argument that you have entered.
 *
 * This command is provided as an example for you to learn how to create console commands.
 *
 * @author Qiang Xue <qiang.xue@gmail.com>
 * @since 2.0
 */
class HelloController extends Controller
{
    /**
     * This command echoes what you have entered as the message.
     * @param string $message the message to be echoed.
     * @return int Exit code
     */
    public function actionIndex($message = 'hello world')
    {
        echo $message . "\n";

        return ExitCode::OK;
    }

    public function actionCheckSpCred()
    {
        // See README for more information on the Configuration object's options
        $config = new \SellingPartnerApi\Configuration([
            "lwaClientId" => "amzn1.application-oa2-client.112d6b357bca4eb688a94281142f86e9",
            "lwaClientSecret" => "amzn1.oa2-cs.v1.e2fe4ca28687cdabbe851a0688ed7e63a1eecf51ad26bd1fd175704a2eb71746",
            "lwaRefreshToken" => "Atzr|IwEBIEkPM53HHTLnhsvKOdy-uwDHzzqPY_Sp4EJRUCWSZ1aS_r8LVD7pPdE7yaveMZbJM4kmj7d-Vzk7yZe-sq6BdIVesvwbzL7F19N439PCCKRiB75xRCEcd2H8eo1i9EbGQ_XqRA_b7vWctaqei6YNlKnSrHGf-dEMn61-Bn36274tMhDagTHqCJq-FidmyZHrGXYwnqdubPYX6ji2GdV7diWYrbvWpT6DIrT0YNsKHMX4xnJbEgIoDmKgJwJriRITcOqf3-26tpn2drK_neN_rhm3wiBqZxx3lzPpig5u_S-mZydbbXUp7awhisTp3U7p08qqil5HVU0wG4xzWEckem_c",
            "awsAccessKeyId" => "AKIA2FN7DZKESZT7SUP5",
            "awsSecretAccessKey" => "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",
            "endpoint" => \SellingPartnerApi\Endpoint::NA,  // or another endpoint from lib/Endpoints.php
            //"roleArn" => "arn:aws:iam::230850906278:user/beezboard-app",
        ]);
        $api = new SellersV1Api($config);
        $result = $api->getMarketplaceParticipations();
        print_r($result);
        $apiInstance = new \SellingPartnerApi\Api\CatalogItemsV0Api($config);
        $marketplace_id = 'ATVPDKIKX0DER'; // string | A marketplace identifier. Specifies the marketplace for the item.
        $asin = 'B0C15KRCWR'; // string | The Amazon Standard Identification Number (ASIN) of the item.

        try {
            $result = $apiInstance->getCatalogItem($marketplace_id, $asin);
            print_r($result->getPayload()->getAttributeSets());
        } catch (Exception $e) {
            echo 'Exception when calling CatalogItemsV0Api->getCatalogItem: ', $e->getMessage(), PHP_EOL;
        }
    }
}
