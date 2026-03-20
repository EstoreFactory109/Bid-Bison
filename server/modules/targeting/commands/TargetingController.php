<?php

namespace app\modules\targeting\commands;


use app\components\ClimateHelper;
use app\components\DateHelper;
use app\components\DbHelper;
use app\components\LogHelper;
use app\models\User;
use app\models\UserCredentials;
use app\modules\advertising\components\amazonAdvertisingApi\AmazonAdvertisingHelper;
use app\modules\advertising\components\CampaignHelper;
use yii\console\Controller;
use yii\db\Connection;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;

/**
 * Class CampaignController
 * @package app\modules\advertising\commands
 */
class TargetingController extends Controller
{
    public $climateObj, $logHelperObj, $amazonAdvertisingObj, $dbHelperObj;
    CONST DELAY_PROCESS = 120;

    public function __construct($id, $module, $config = [])
    {
        $this->climateObj = new ClimateHelper();
        $this->logHelperObj = (new LogHelper());
        $this->dbHelperObj = (new DbHelper());
        $this->amazonAdvertisingObj = (new AmazonAdvertisingHelper());

        parent::__construct($id, $module, $config);
    }

    /**
     * Sync keyword data
     * @param null $id
     */
    public function actionSyncKeywordData($id = null)
    {
        try {
            $userData = User::getUserData($id);
            foreach ($userData as $user) {
                try {
                    if ($user->db_name) {
                        $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                        $dbConnection->open();

                        $endDate = date('Y-m-d');
                        $startDate = date('Y-m-d', strtotime('-7 days', time()));
                        $dateRanges = DateHelper::getDateRange($startDate, $endDate);
                        $spTargetingData = $sbTargetingData = [];
                        $userCredentials = $dbConnection->createCommand('SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type group by marketplace_id ', [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE])->queryAll();
                        if(!empty($userCredentials)) {
                            foreach ($userCredentials as $userCredential) {
                                $marketplaceId = isset($userCredential['marketplace_id']) ? $userCredential['marketplace_id'] : null;

                                $allPortfolioData = $this->amazonAdvertisingObj->getPortfolioListV3($dbConnection, $userCredential);
                                $allPortfolio = array_column($allPortfolioData, 'name', 'portfolioId');

                                $allCampaignList = $dbConnection->createCommand("SELECT campaign_id,targeting_settings FROM all_campaign_list WHERE marketplace_id = '{$marketplaceId}' ")->queryAll();
                                $allCampaign = array_column($allCampaignList, 'targeting_settings', 'campaign_id');

                                $logsList = $dbConnection->createCommand("SELECT * FROM system_event_processes WHERE 
                                        JSON_VALID(event_details) = 1
                                        AND (JSON_EXTRACT(event_details, '$.record_type') = 'spTargeting' ) 
                                        AND event_name = 'SPONSORED_PRODUCTS' 
                                        AND JSON_EXTRACT(event_details, '$.sync_keyword_data') IS NULL 
                                        AND event_status = 'DONE'
                                        AND marketplace_id = '".$marketplaceId."'
                                        ORDER BY event_date DESC LIMIT 25  ")->queryAll();
                                if(!empty($logsList)) {
                                    foreach ($logsList as $log) {
                                        $date = $log['event_date'];
                                        $eventName = $log['event_name'];

                                        $spTargetingReportData = $dbConnection->createCommand("SELECT * FROM sp_targeting_report WHERE keyword_type IN ('PHRASE','EXACT','BROAD') AND report_date = '{$date}' AND marketplace_id = '{$marketplaceId}' ")->queryAll();
                                        if(!empty($spTargetingReportData)) {
                                            $spTargetingData = [];
                                            $dbConnection->createCommand()->delete('all_targeting_list', ['report_date' => $date, 'campaign_type' => 'SPONSORED_PRODUCTS', 'marketplace_id' => $marketplaceId])->execute();
                                            foreach ($spTargetingReportData as $spItem) {
                                                $portfolioName = isset($allPortfolio[$spItem['portfolio_id']]) ? $allPortfolio[$spItem['portfolio_id']] : null;
                                                $targetingType = isset($allCampaign[$spItem['campaign_id']]) ? $allCampaign[$spItem['campaign_id']] : null;
                                                $spTargetingData[] = [
                                                    'report_date' => $date,
                                                    'keyword_id' => isset($spItem['keyword_id']) ? $spItem['keyword_id'] : null,
                                                    'keyword' => isset($spItem['keyword']) ? $spItem['keyword'] : null,
                                                    'ad_keyword_status' => isset($spItem['ad_keyword_status']) ? $spItem['ad_keyword_status'] : null,
                                                    'campaign_name' => isset($spItem['campaign_name']) ? $spItem['campaign_name'] : null,
                                                    'campaign_id' => isset($spItem['campaign_id']) ? $spItem['campaign_id'] : null,
                                                    'campaign_type' => 'SPONSORED_PRODUCTS',
                                                    'campaign_status' => isset($spItem['campaign_status']) ? $spItem['campaign_status'] : null,
                                                    'impressions' => isset($spItem['impressions']) ? $spItem['impressions'] : null,
                                                    'clicks' => isset($spItem['clicks']) ? $spItem['clicks'] : null,
                                                    'cost_per_click' => isset($spItem['cost_per_click']) ? $spItem['cost_per_click'] : null,
                                                    'click_through_rate' => isset($spItem['click_through_rate']) ? $spItem['click_through_rate'] : null,
                                                    'cost' => isset($spItem['cost']) ? $spItem['cost'] : null,
                                                    'purchases1d' => isset($spItem['purchases1d']) ? $spItem['purchases1d'] : 0,
                                                    'purchases7d' => isset($spItem['purchases7d']) ? $spItem['purchases7d'] : 0,
                                                    'purchases14d' => isset($spItem['purchases14d']) ? $spItem['purchases14d'] : 0,
                                                    'purchases30d' => isset($spItem['purchases30d']) ? $spItem['purchases30d'] : null,
                                                    'sales1d' => isset($spItem['sales1d']) ? $spItem['sales1d'] : 0,
                                                    'sales7d' => isset($spItem['sales7d']) ? $spItem['sales7d'] : 0,
                                                    'sales14d' => isset($spItem['sales14d']) ? $spItem['sales14d'] : 0,
                                                    'sales30d' => isset($spItem['sales30d']) ? $spItem['sales30d'] : null,
                                                    'portfolio_id' => isset($spItem['portfolio_id']) ? $spItem['portfolio_id'] : null,
                                                    'portfolio_name' => $portfolioName,
                                                    'keyword_bid' => isset($spItem['keyword_bid']) ? $spItem['keyword_bid'] : null,
                                                    'ad_group_name' => isset($spItem['ad_group_name']) ? $spItem['ad_group_name'] : null,
                                                    'ad_group_id' => isset($spItem['ad_group_id']) ? $spItem['ad_group_id'] : null,
                                                    'keyword_type' => isset($spItem['keyword_type']) ? $spItem['keyword_type'] : null,
                                                    'match_type' => isset($spItem['match_type']) ? $spItem['match_type'] : null,
                                                    'targeting_type' => $targetingType,
                                                    'marketplace_id' => isset($spItem['marketplace_id']) ? $spItem['marketplace_id'] : null,
                                                    'marketplace' => isset($spItem['marketplace']) ? $spItem['marketplace'] : null,
                                                    'region' => isset($spItem['region']) ? $spItem['region'] : null,
                                                    'created_at' => time(),
                                                    'updated_at' => time()
                                                ];
                                            }
                                            if(!empty($spTargetingData)) {
                                                $chunkArray = array_chunk($spTargetingData, 1500);
                                                foreach ($chunkArray as $index => $reportData) {
                                                    $dataColumns = array_keys($reportData[0]);
                                                    $dataValues = [];
                                                    foreach ($reportData as $reValue) {
                                                        $dataValues [] = array_values($reValue);
                                                    }
                                                    $dbConnection->createCommand()->batchInsert('all_targeting_list', $dataColumns, $dataValues)->execute();
                                                    $this->climateObj->climate()->blue("Sync keyword SP data: " . $index . $date . " data Saved. ");
                                                }
                                            }
                                        }
                                        if(!empty($log['event_details'])) {
                                            $eventDetails = Json::decode($log['event_details']);
                                            $eventDetails['sync_keyword_data'] = "DONE";
                                            $dbConnection->createCommand()->update('system_event_processes', ['event_details' => Json::encode($eventDetails)], ['id' => $log['id']])->execute();
                                        }
                                    }
                                }

                                $logsList = $dbConnection->createCommand("SELECT * FROM system_event_processes WHERE 
                                        JSON_VALID(event_details) = 1
                                        AND (JSON_EXTRACT(event_details, '$.record_type') = 'sbTargeting' ) 
                                        AND JSON_EXTRACT(event_details, '$.sync_keyword_data') IS NULL 
                                        AND event_name = 'SPONSORED_BRANDS' 
                                        AND event_status = 'DONE'
                                        AND marketplace_id = '".$marketplaceId."'
                                        ORDER BY event_date DESC LIMIT 25  ")->queryAll();
                                if(!empty($logsList)) {
                                    foreach ($logsList as $log) {
                                        $date = $log['event_date'];
                                        $eventName = $log['event_name'];

                                        $sbTargetingReportData = $dbConnection->createCommand("SELECT * FROM sb_targeting_report WHERE keyword_type IN ('PHRASE','EXACT','BROAD') AND report_date = '{$date}' AND marketplace_id = '{$marketplaceId}' ")->queryAll();
                                        if(!empty($sbTargetingReportData)) {
                                            $sbTargetingData = [];
                                            $dbConnection->createCommand()->delete('all_targeting_list', ['report_date' => $date, 'campaign_type' => 'SPONSORED_BRANDS', 'marketplace_id' => $marketplaceId])->execute();
                                            foreach ($sbTargetingReportData as $sbItem) {
                                                $targetingType = isset($allCampaign[$sbItem['campaign_id']]) ? $allCampaign[$sbItem['campaign_id']] : null;
                                                $sbTargetingData[] = [
                                                    'report_date' => $date,
                                                    'keyword_id' => isset($sbItem['keyword_id']) ? $sbItem['keyword_id'] : null,
                                                    'keyword' => isset($sbItem['keyword_text']) ? $sbItem['keyword_text'] : null,
                                                    'ad_keyword_status' => isset($sbItem['ad_keyword_status']) ? $sbItem['ad_keyword_status'] : null,
                                                    'campaign_name' => isset($sbItem['campaign_name']) ? $sbItem['campaign_name'] : null,
                                                    'campaign_id' => isset($sbItem['campaign_id']) ? $sbItem['campaign_id'] : null,
                                                    'campaign_type' => 'SPONSORED_BRANDS',
                                                    'campaign_status' => isset($sbItem['campaign_status']) ? $sbItem['campaign_status'] : null,
                                                    'impressions' => isset($sbItem['impressions']) ? $sbItem['impressions'] : null,
                                                    'clicks' => isset($sbItem['clicks']) ? $sbItem['clicks'] : null,
                                                    'cost' => isset($sbItem['cost']) ? $sbItem['cost'] : null,
                                                    'purchases14d' => isset($sbItem['purchases']) ? $sbItem['purchases'] : 0,
                                                    'sales14d' => isset($sbItem['sales']) ? $sbItem['sales'] : 0,
                                                    'keyword_bid' => isset($sbItem['keyword_bid']) ? $sbItem['keyword_bid'] : null,
                                                    'ad_group_name' => isset($sbItem['ad_group_name']) ? $sbItem['ad_group_name'] : null,
                                                    'ad_group_id' => isset($sbItem['ad_group_id']) ? $sbItem['ad_group_id'] : null,
                                                    'keyword_type' => isset($sbItem['keyword_type']) ? $sbItem['keyword_type'] : null,
                                                    'match_type' => isset($sbItem['match_type']) ? $sbItem['match_type'] : null,
                                                    'targeting_type' => $targetingType,
                                                    'marketplace_id' => isset($sbItem['marketplace_id']) ? $sbItem['marketplace_id'] : null,
                                                    'marketplace' => isset($sbItem['marketplace']) ? $sbItem['marketplace'] : null,
                                                    'region' => isset($sbItem['region']) ? $sbItem['region'] : null,
                                                    'created_at' => time(),
                                                    'updated_at' => time()
                                                ];
                                            }
                                            if(!empty($sbTargetingData)) {
                                                $chunkSbArray = array_chunk($sbTargetingData, 1500);
                                                foreach ($chunkSbArray as $index => $sbReportData) {
                                                    $dataColumns = array_keys($sbReportData[0]);
                                                    $dataValues = [];
                                                    foreach ($sbReportData as $reValue) {
                                                        $dataValues [] = array_values($reValue);
                                                    }
                                                    $dbConnection->createCommand()->batchInsert('all_targeting_list', $dataColumns, $dataValues)->execute();
                                                    $this->climateObj->climate()->blue("Sync keyword SB data: " . $index . $date . " data Saved. ");
                                                }
                                            }
                                        }
                                        if(!empty($log['event_details'])) {
                                            $eventDetails = Json::decode($log['event_details']);
                                            $eventDetails['sync_keyword_data'] = "DONE";
                                            $dbConnection->createCommand()->update('system_event_processes', ['event_details' => Json::encode($eventDetails)], ['id' => $log['id']])->execute();
                                        }
                                    }
                                }


                            }
                        }

                        $dbConnection->close();
                    }
                } catch (\Exception $e) {
                    $this->climateObj->climate()->red($e->getMessage());
                    $this->logHelperObj->userSystemLog($user->id, 'Something went wrong while sync targeting data', 'Error', $e->getCode(), $e);
                }
            }
        } catch (\Exception $e) {
            $this->climateObj->climate()->red($e->getMessage());
            $this->logHelperObj->adminSystemLog(null, 'Something went wrong while sync targeting data', 'Error', $e->getCode(), $e);
        }
    }

    /**
     * Sync search-term data
     * @param null $id
     */
    public function actionSyncSearchTermData($id = null)
    {
        try {
            $userData = User::getUserData($id);
            foreach ($userData as $user) {
                try {
                    if ($user->db_name) {
                        $dbConnection = $this->dbHelperObj->getUserDBConnection($user);
                        $dbConnection->open();

                        $endDate = date('Y-m-d');
                        $startDate = date('Y-m-d', strtotime('-7 days', time()));
                        $dateRanges = DateHelper::getDateRange($startDate, $endDate);
                        $spSearchTermData = $sbSearchTermData = [];
                        $userCredentials = $dbConnection->createCommand('SELECT * FROM user_credentials WHERE status=:status AND credential_type=:credential_type group by marketplace_id ', [':status' => 1, ':credential_type' => UserCredentials::ADVERTISING_API_TYPE])->queryAll();
                        if(!empty($userCredentials)) {
                            foreach ($userCredentials as $userCredential) {
                                $marketplaceId = isset($userCredential['marketplace_id']) ? $userCredential['marketplace_id'] : null;

                                $allPortfolioData = $this->amazonAdvertisingObj->getPortfolioListV3($dbConnection, $userCredential);
                                $allPortfolio = array_column($allPortfolioData, 'name', 'portfolioId');

                                $allCampaignList = $dbConnection->createCommand("SELECT campaign_id,targeting_settings FROM all_campaign_list WHERE marketplace_id = '".$marketplaceId."' ")->queryAll();
                                $allCampaignData = array_column($allCampaignList, 'targeting_settings', 'campaign_id');

                                $logsList = $dbConnection->createCommand("SELECT * FROM system_event_processes WHERE 
                                    JSON_VALID(event_details) = 1
                                    AND (JSON_EXTRACT(event_details, '$.record_type') = 'spSearchTerm' ) 
                                    AND JSON_EXTRACT(event_details, '$.sync_search_term') IS NULL 
                                    AND event_status = 'DONE'
                                    AND marketplace_id = '".$marketplaceId."'
                                    ORDER BY event_date DESC LIMIT 25  ")->queryAll();
                                if(!empty($logsList)) {
                                    foreach ($logsList as $log) {
                                        $date = $log['event_date'];
                                        $eventName = $log['event_name'];

                                        $spSearchTermReportData = $dbConnection->createCommand("SELECT * FROM sp_search_term_report WHERE report_date = '{$date}' AND marketplace_id = '{$marketplaceId}' ")->queryAll();
                                        if(!empty($spSearchTermReportData)) {
                                            $spSearchTermData = [];
                                            $dbConnection->createCommand()->delete('all_search_term_list', ['report_date' => $date, 'campaign_type' => 'SPONSORED_PRODUCTS', 'marketplace_id' => $marketplaceId])->execute();
                                            foreach ($spSearchTermReportData as $spItem) {
                                                $portfolioName = isset($allPortfolio[$spItem['portfolio_id']]) ? $allPortfolio[$spItem['portfolio_id']] : null;
                                                $spSearchTermData[] = [
                                                    'report_date' => $date,
                                                    'search_term' => isset($spItem['search_term']) ? $spItem['search_term'] : null,
                                                    'keyword' => isset($spItem['keyword']) ? $spItem['keyword'] : null,
                                                    'keyword_id' => isset($spItem['keyword_id']) ? $spItem['keyword_id'] : null,
                                                    'ad_keyword_status' => isset($spItem['ad_keyword_status']) ? $spItem['ad_keyword_status'] : null,
                                                    'keyword_bid' => isset($spItem['keyword_bid']) ? $spItem['keyword_bid'] : null,
                                                    'keyword_type' => isset($spItem['keyword_type']) ? $spItem['keyword_type'] : null,
                                                    'match_type' => isset($spItem['match_type']) ? $spItem['match_type'] : null,
                                                    'portfolio_id' => isset($spItem['portfolio_id']) ? $spItem['portfolio_id'] : null,
                                                    'portfolio_name' => $portfolioName,
                                                    'campaign_name' => isset($spItem['campaign_name']) ? $spItem['campaign_name'] : null,
                                                    'campaign_id' => isset($spItem['campaign_id']) ? $spItem['campaign_id'] : null,
                                                    'campaign_type' => 'SPONSORED_PRODUCTS',
                                                    'campaign_status' => isset($spItem['campaign_status']) ? $spItem['campaign_status'] : null,
                                                    'targeting_type' => isset($allCampaignData[$spItem['campaign_id']]) ? $allCampaignData[$spItem['campaign_id']] : null,
                                                    'ad_group_name' => isset($spItem['ad_group_name']) ? $spItem['ad_group_name'] : null,
                                                    'ad_group_id' => isset($spItem['ad_group_id']) ? $spItem['ad_group_id'] : null,
                                                    'impressions' => isset($spItem['impressions']) ? $spItem['impressions'] : null,
                                                    'clicks' => isset($spItem['clicks']) ? $spItem['clicks'] : null,
                                                    'cost' => isset($spItem['cost']) ? $spItem['cost'] : null,
                                                    'purchases1d' => isset($spItem['purchases1d']) ? $spItem['purchases1d'] : 0,
                                                    'purchases7d' => isset($spItem['purchases7d']) ? $spItem['purchases7d'] : 0,
                                                    'purchases14d' => isset($spItem['purchases14d']) ? $spItem['purchases14d'] : 0,
                                                    'purchases30d' => isset($spItem['purchases30d']) ? $spItem['purchases30d'] : null,
                                                    'sales1d' => isset($spItem['sales1d']) ? $spItem['sales1d'] : 0,
                                                    'sales7d' => isset($spItem['sales7d']) ? $spItem['sales7d'] : 0,
                                                    'sales14d' => isset($spItem['sales14d']) ? $spItem['sales14d'] : 0,
                                                    'sales30d' => isset($spItem['sales30d']) ? $spItem['sales30d'] : null,
                                                    'marketplace_id' => isset($spItem['marketplace_id']) ? $spItem['marketplace_id'] : null,
                                                    'marketplace' => isset($spItem['marketplace']) ? $spItem['marketplace'] : null,
                                                    'region' => isset($spItem['region']) ? $spItem['region'] : null,
                                                    'created_at' => time(),
                                                    'updated_at' => time()
                                                ];
                                            }
                                            if(!empty($spSearchTermData)) {
                                                $chunkArray = array_chunk($spSearchTermData, 1500);
                                                foreach ($chunkArray as $index => $reportData) {
                                                    $dataColumns = array_keys($reportData[0]);
                                                    $dataValues = [];
                                                    foreach ($reportData as $reValue) {
                                                        $dataValues [] = array_values($reValue);
                                                    }
                                                    $dbConnection->createCommand()->batchInsert('all_search_term_list', $dataColumns, $dataValues)->execute();
                                                    $this->climateObj->climate()->blue("Sync search-term SP data: " . $index. " " . $date . " data Saved. ");
                                                }
                                            }
                                        }
                                        if(!empty($log['event_details'])) {
                                            $eventDetails = Json::decode($log['event_details']);
                                            $eventDetails['sync_search_term'] = "DONE";
                                            $dbConnection->createCommand()->update('system_event_processes', ['event_details' => Json::encode($eventDetails)], ['id' => $log['id']])->execute();
                                        }
                                    }
                                }


                                $sbLogsList = $dbConnection->createCommand("SELECT * FROM system_event_processes WHERE 
                                    JSON_VALID(event_details) = 1
                                    AND (JSON_EXTRACT(event_details, '$.record_type') = 'sbSearchTerm' )  
                                    AND JSON_EXTRACT(event_details, '$.sync_search_term') IS NULL 
                                    AND event_status = 'DONE'
                                    AND marketplace_id = '".$marketplaceId."'
                                    ORDER BY event_date DESC LIMIT 25  ")->queryAll();
                                if(!empty($sbLogsList)) {
                                    foreach ($sbLogsList as $log) {
                                        $date = $log['event_date'];
                                        $eventName = $log['event_name'];

                                        $sbSearchTermReportData = $dbConnection->createCommand("SELECT * FROM sb_search_term_report WHERE report_date = '{$date}' AND marketplace_id = '{$marketplaceId}' ")->queryAll();
                                        if(!empty($sbSearchTermReportData)) {
                                            $sbSearchTermData = [];
                                            $dbConnection->createCommand()->delete('all_search_term_list', ['report_date' => $date, 'campaign_type' => 'SPONSORED_BRANDS', 'marketplace_id' => $marketplaceId])->execute();
                                            foreach ($sbSearchTermReportData as $sbItem) {
                                                $sbSearchTermData[] = [
                                                    'report_date' => $date,
                                                    'search_term' => isset($sbItem['search_term']) ? $sbItem['search_term'] : null,
                                                    'keyword_id' => isset($sbItem['keyword_id']) ? $sbItem['keyword_id'] : null,
                                                    'keyword' => isset($sbItem['keyword']) ? $sbItem['keyword'] : null,
                                                    'campaign_name' => isset($sbItem['campaign_name']) ? $sbItem['campaign_name'] : null,
                                                    'campaign_id' => isset($sbItem['campaign_id']) ? $sbItem['campaign_id'] : null,
                                                    'campaign_type' => 'SPONSORED_BRANDS',
                                                    'campaign_status' => isset($sbItem['campaign_status']) ? $sbItem['campaign_status'] : null,
                                                    'targeting_type' => isset($allCampaignData[$sbItem['campaign_id']]) ? $allCampaignData[$sbItem['campaign_id']] : null,
                                                    'impressions' => isset($sbItem['impressions']) ? $sbItem['impressions'] : null,
                                                    'clicks' => isset($sbItem['clicks']) ? $sbItem['clicks'] : null,
                                                    'cost' => isset($sbItem['cost']) ? $sbItem['cost'] : null,
                                                    'purchases14d' => isset($sbItem['purchases']) ? $sbItem['purchases'] : 0,
                                                    'sales14d' => isset($sbItem['sales']) ? $sbItem['sales'] : 0,
                                                    'keyword_bid' => isset($sbItem['keyword_bid']) ? $sbItem['keyword_bid'] : null,
                                                    'ad_group_name' => isset($sbItem['ad_group_name']) ? $sbItem['ad_group_name'] : null,
                                                    'ad_group_id' => isset($sbItem['ad_group_id']) ? $sbItem['ad_group_id'] : null,
                                                    'keyword_type' => isset($sbItem['match_type']) ? $sbItem['match_type'] : null,
                                                    'match_type' => isset($sbItem['match_type']) ? $sbItem['match_type'] : null,
                                                    'marketplace_id' => isset($sbItem['marketplace_id']) ? $sbItem['marketplace_id'] : null,
                                                    'marketplace' => isset($sbItem['marketplace']) ? $sbItem['marketplace'] : null,
                                                    'region' => isset($sbItem['region']) ? $sbItem['region'] : null,
                                                    'created_at' => time(),
                                                    'updated_at' => time()
                                                ];
                                            }
                                            if(!empty($sbSearchTermData)) {
                                                $chunkSbArray = array_chunk($sbSearchTermData, 1500);
                                                foreach ($chunkSbArray as $index => $sbReportData) {
                                                    $dataColumns = array_keys($sbReportData[0]);
                                                    $dataValues = [];
                                                    foreach ($sbReportData as $reValue) {
                                                        $dataValues [] = array_values($reValue);
                                                    }
                                                    $dbConnection->createCommand()->batchInsert('all_search_term_list', $dataColumns, $dataValues)->execute();
                                                    $this->climateObj->climate()->blue("Sync Search-term SB data: " . $index ." ". $date . " data Saved. ");
                                                }
                                            }
                                        }
                                        if(!empty($log['event_details'])) {
                                            $eventDetails = Json::decode($log['event_details']);
                                            $eventDetails['sync_search_term'] = "DONE";
                                            $dbConnection->createCommand()->update('system_event_processes', ['event_details' => Json::encode($eventDetails)], ['id' => $log['id']])->execute();
                                        }
                                    }
                                }
                            }
                        }

                        $dbConnection->close();
                    }
                } catch (\Exception $e) {
                    $this->climateObj->climate()->red($e->getMessage());
                    $this->logHelperObj->userSystemLog($user->id, 'Something went wrong while sync search-term data', 'Error', $e->getCode(), $e);
                }
            }
        } catch (\Exception $e) {
            $this->climateObj->climate()->red($e->getMessage());
            $this->logHelperObj->adminSystemLog(null, 'Something went wrong while sync search-term data', 'Error', $e->getCode(), $e);
        }
    }


}