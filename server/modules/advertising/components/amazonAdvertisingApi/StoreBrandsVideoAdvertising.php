<?php

namespace app\modules\advertising\components\amazonAdvertisingApi;


use app\components\CampaignHelper;
use app\components\DbHelper;
use app\models\Brand;
use app\models\CampaignBrandData;
use app\models\CampaignBrandRule;
use yii\base\Component;
use yii\db\Connection;

class StoreBrandsVideoAdvertising extends Component
{
    public function saveAdvertisingCampaignData($user, $adData, $logData, $profileId)
    {
        if ($user->db_name) {
            $dbHelperObj = new DbHelper();
            $db = $dbHelperObj->getUserDBConnection($user);
        } else {
            $db = \Yii::$app->db;
        }
        $db->open();
        $status = false;
        Brand::setDb($user->db_name);
        $brandList = Brand::getBrandList(false);
        CampaignBrandData::setDb($user->db_name);
        $campaignBrandList = CampaignBrandData::getCampaignBrandList();
        CampaignBrandRule::setDb($user->db_name);
        $campaignBrandRules = CampaignBrandRule::find()->asArray()->all();

        $reportData = [];
        foreach ($adData as $ad) {
            $campaignId = isset($ad['campaignId']) ? $ad['campaignId'] : null;
            if ($campaignId) {
                $campaignBrandId = null;
                $brandId = isset($campaignBrandList[$campaignId]) ? $campaignBrandList[$campaignId] : null;
                if (is_null($brandId)) {
                    $campaignBrandId = CampaignHelper::getBrandId($ad['campaignName'], $brandList, $campaignBrandRules);
                } else {
                    $campaignBrandId = $brandId;
                }
                if (is_null($campaignBrandId)) {
                    $campaignBrandId = 1;
                }
                $reportData[] = [
                    'report_date' => $logData['event_date'],
                    'marketplace_id' =>  $logData['marketplace_id'],
                    'marketplace' =>$logData['marketplace'],
                    'brand_id' => $campaignBrandId,
                    'system_event_process_id' =>$logData['id'],
                    'profile_id' =>$profileId,
                    'campaign_name' => (isset($ad['campaignName'])) ? $ad['campaignName'] : '',
                    'campaign_id' => (isset($ad['campaignId'])) ? $ad['campaignId'] : '',
                    'campaign_status' => (isset($ad['campaignStatus'])) ? $ad['campaignStatus'] : '',
                    'campaign_budget' => (isset($ad['campaignBudget'])) ? $ad['campaignBudget'] : '',
                    'campaign_budget_type' => (isset($ad['campaignBudgetType'])) ? $ad['campaignBudgetType'] : '',
                    'clicks' => (int)$ad['clicks'],
                    'impressions' => (int)$ad['impressions'],
                    'cost' => (float)$ad['cost'],
                    'attributed_sales_14d' => (isset($ad['attributedSales14d'])) ? (float)$ad['attributedSales14d'] : 0.0,
                    'attributed_sales_14d_same_sku' => (isset($ad['attributedSales14dSameSKU'])) ? (float)$ad['attributedSales14dSameSKU'] : 0.0,
                    'attributed_conversions_14d' => (isset($ad['attributedConversions14d'])) ? (float)$ad['attributedConversions14d'] : 0.0,
                    'attributed_conversions_14d_same_sku' => (isset($ad['attributedConversions14dSameSKU'])) ? (int)$ad['attributedConversions14dSameSKU'] : 0.0,
                    'created_at' => time(),
                    'updated_at' => time(),
                ];
            }
        }
        if (!empty($reportData)) {
            $chunkArray = array_chunk($reportData, 2000);
            $db->createCommand('DELETE FROM advertising_brands_video_campaigns_report WHERE report_date=:report_date and profile_id=:profile_id', [':report_date' => $logData['event_date'],':profile_id' => $profileId])->execute();
            foreach ($chunkArray as $index => $reportData) {
                $dataColumns = array_keys($reportData[0]);
                $dataValues = [];
                foreach ($reportData as $reValue) {
                    $dataValues [] = array_values($reValue);
                }
                $status = $db->createCommand()->batchInsert('advertising_brands_video_campaigns_report', $dataColumns, $dataValues)->execute();
            }
            $db->close();
            return ($status) ? true : false;

        } else {
            return false;
        }
    }
}
