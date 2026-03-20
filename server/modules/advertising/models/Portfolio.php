<?php

namespace app\modules\advertising\models;

use app\components\DateHelper;
use app\components\DbHelper;
use app\components\LogHelper;
use app\models\DbConnection;
use app\models\UserCredentials;
use app\modules\advertising\models\SpTargetingReport;
use app\modules\report\models\OrderReportData;
use Yii;
use yii\base\Model;
use yii\debug\models\search\Db;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;

/**
 * Class Dashboard
 * @package app\modules\advertising\models
 * @author <GAMITG>
 */
class Portfolio extends Model
{
    public $start_date, $end_date, $match_type, $advertising_type, $metrics, $logHelperObj, $dbHelperObj,
        $marketplace_id, $prev_start_date, $prev_end_date;

    public function __construct($config = [])
    {
        $this->logHelperObj = (new LogHelper());
        $this->dbHelperObj = (new DbHelper());
        parent::__construct($config);
    }

    public function rules()
    {
        return [
            [['start_date', 'end_date', 'match_type', 'advertising_type', 'metrics', 'marketplace_id', 'prev_start_date', 'prev_end_date'], 'safe'],
        ];
    }

    public function getPortfolioCampaignData($dbConnection)
    {
        $allData = [];
        $allCampaigns = $dbConnection->createCommand("SELECT 
            campaign_id, portfolio_id, ad_type, campaign_name, start_date, end_date, state, budget_amount,
            targeting_settings, top_of_search_placement
            FROM all_campaign_list
            WHERE marketplace_id = '{$this->marketplace_id}' AND portfolio_id IS NOT NULL
            GROUP BY campaign_id, portfolio_id
            ")->queryAll();

        $spCampaignReport = $dbConnection->createCommand("SELECT 
            campaign_id,
            IFNULL(SUM(impressions), 0) as impressions,
            IFNULL(SUM(clicks), 0) as clicks,
            ROUND(IFNULL(SUM(cost), 0), 2) as spend,
            ROUND(IFNULL(SUM(sales14d), 0), 2) as sales14d
            FROM sp_targeting_report
            WHERE report_date >= '{$this->start_date}' AND report_date <= '{$this->end_date}' AND marketplace_id = '{$this->marketplace_id}'
            GROUP BY campaign_id
            ")->queryAll();

        $sbCampaignReport = $dbConnection->createCommand("SELECT 
            campaign_id,
            IFNULL(SUM(impressions), 0) as impressions,
            IFNULL(SUM(clicks), 0) as clicks,
            ROUND(IFNULL(SUM(cost), 0), 2) as spend,
            ROUND(IFNULL(SUM(sales), 0), 2) as sales14d
            FROM sb_campaigns_report
            WHERE report_date >= '{$this->start_date}' AND report_date <= '{$this->end_date}' AND marketplace_id = '{$this->marketplace_id}'
            GROUP BY campaign_id
            ")->queryAll();

        $sdCampaignReport = $dbConnection->createCommand("SELECT 
            campaign_id,
            IFNULL(SUM(impressions), 0) as impressions,
            IFNULL(SUM(clicks), 0) as clicks,
            ROUND(IFNULL(SUM(cost), 0), 2) as spend,
            ROUND(IFNULL(SUM(sales), 0), 2) as sales14d
            FROM sd_campaigns_report
            WHERE report_date >= '{$this->start_date}' AND report_date <= '{$this->end_date}' AND marketplace_id = '{$this->marketplace_id}'
            GROUP BY campaign_id
            ")->queryAll();

        $allCampaignReportData = ArrayHelper::merge($spCampaignReport, $sbCampaignReport, $sdCampaignReport);
        $allCampaignData = array_column($allCampaignReportData, null, 'campaign_id');
        
        if(!empty($allCampaigns)) {
            foreach ($allCampaigns as $item) {
                if(empty($allData[$item['portfolio_id']])) {
                    $allData[$item['portfolio_id']] = [
                        'impressions' => 0,
                        'clicks' => 0,
                        'cost' => 0,
                        'sales14d' => 0,
                        'ACos' => 0,
                        'RoAS' => 0,
                        'RoAS_per' => 0,
                        'SPC' => 0,
                        'CPC' => 0,
                        'CPM' => 0,
                        'SPM' => 0,
                        'CTR' => 0,
                    ];
                }
                $campaign = isset($allCampaignData[$item['campaign_id']]) ? $allCampaignData[$item['campaign_id']] : [];
                $allData[$item['portfolio_id']]['impressions'] += isset($campaign['impressions']) ? $campaign['impressions'] : 0;
                $allData[$item['portfolio_id']]['clicks'] += isset($campaign['clicks']) ? $campaign['clicks'] : 0;
                $allData[$item['portfolio_id']]['cost'] += isset($campaign['spend']) ? $campaign['spend'] : 0;
                $allData[$item['portfolio_id']]['sales14d'] += isset($campaign['sales14d']) ? $campaign['sales14d'] : 0;
                if($allData[$item['portfolio_id']]['sales14d'] > 0) {
                    $allData[$item['portfolio_id']]['ACos'] = round((($allData[$item['portfolio_id']]['cost'] / $allData[$item['portfolio_id']]['sales14d']) * 100), 2);
                }
                if($allData[$item['portfolio_id']]['cost'] > 0) {
                    $allData[$item['portfolio_id']]['RoAS'] = round((($allData[$item['portfolio_id']]['sales14d'] / $allData[$item['portfolio_id']]['cost'])), 2);
                }
                if($allData[$item['portfolio_id']]['cost'] > 0) {
                    $allData[$item['portfolio_id']]['RoAS_per'] = round((($allData[$item['portfolio_id']]['sales14d'] / $allData[$item['portfolio_id']]['cost']) * 100), 2);
                }
                if($allData[$item['portfolio_id']]['clicks'] > 0) {
                    $allData[$item['portfolio_id']]['SPC'] = round((($allData[$item['portfolio_id']]['sales14d'] / $allData[$item['portfolio_id']]['clicks'])), 2);
                }
                if($allData[$item['portfolio_id']]['clicks'] > 0) {
                    $allData[$item['portfolio_id']]['CPC'] = round((($allData[$item['portfolio_id']]['cost'] / $allData[$item['portfolio_id']]['clicks'])), 2);
                }
                if($allData[$item['portfolio_id']]['impressions'] > 0) {
                    $allData[$item['portfolio_id']]['CPM'] = round((($allData[$item['portfolio_id']]['cost'] / $allData[$item['portfolio_id']]['impressions'])*1000), 2);
                }
                if($allData[$item['portfolio_id']]['impressions'] > 0) {
                    $allData[$item['portfolio_id']]['SPM'] = round((($allData[$item['portfolio_id']]['sales14d'] / $allData[$item['portfolio_id']]['impressions'])*1000), 2);
                }
                if($allData[$item['portfolio_id']]['impressions'] > 0) {
                    $allData[$item['portfolio_id']]['CTR'] = round((($allData[$item['portfolio_id']]['clicks'] / $allData[$item['portfolio_id']]['impressions'])*100), 2);
                }
            }
        }
        return $allData;
    }

    public function getCampaignData($allCampaigns = [], $startDate = null, $endDate = null, $marketplaceId = null)
    {
        $allData = $spCampaignReport = $sbCampaignReport = $sdCampaignReport = [];

        $loggedUser = \Yii::$app->params['loggedUserData']['user'];
        if($loggedUser) {
            $dbConnection = $this->dbHelperObj->getUserDBConnection($loggedUser);
            $dbConnection->open();

            $spCampaignReport = $dbConnection->createCommand("SELECT 
            campaign_id,
            IFNULL(SUM(impressions), 0) as impressions,
            IFNULL(SUM(clicks), 0) as clicks,
            ROUND(IFNULL(SUM(cost), 0), 2) as spend,
            ROUND(IFNULL(SUM(sales7d), 0), 2) as sales14d,
            ROUND(IFNULL((SUM(sales7d)/SUM(cost)), 0), 2) as RoAS,
            ROUND(IFNULL((SUM(sales7d)/SUM(cost))*100, 0), 2) as RoAS_per,
            ROUND(IFNULL((SUM(cost)/SUM(sales7d))*100, 0), 2) as ACoS,
            ROUND(IFNULL((SUM(sales7d)/SUM(clicks)), 0), 2) as SPC,
            ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) as CPC,
            ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) as CPM,
            ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) as SPM,
            ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) as CTR
            FROM sp_targeting_report
            WHERE report_date >= '{$this->start_date}' AND report_date <= '{$this->end_date}' AND marketplace_id = '{$this->marketplace_id}'
            GROUP BY campaign_id
            ")->queryAll();

            $sbCampaignReport = $dbConnection->createCommand("SELECT 
            campaign_id,
            IFNULL(SUM(impressions), 0) as impressions,
            IFNULL(SUM(clicks), 0) as clicks,
            ROUND(IFNULL(SUM(cost), 0), 2) as spend,
            ROUND(IFNULL(SUM(sales), 0), 2) as sales14d,
            ROUND(IFNULL((SUM(sales)/SUM(cost)), 0), 2) as RoAS,
            ROUND(IFNULL((SUM(sales)/SUM(cost))*100, 0), 2) as RoAS_per,
            ROUND(IFNULL((SUM(cost)/SUM(sales))*100, 0), 2) as ACoS,
            ROUND(IFNULL((SUM(sales)/SUM(clicks)), 0), 2) as SPC,
            ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) as CPC,
            ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) as CPM,
            ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) as SPM,
            ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) as CTR
            FROM sb_campaigns_report
            WHERE report_date >= '{$this->start_date}' AND report_date <= '{$this->end_date}' AND marketplace_id = '{$this->marketplace_id}'
            GROUP BY campaign_id
            ")->queryAll();

            $sdCampaignReport = $dbConnection->createCommand("SELECT 
            campaign_id,
            IFNULL(SUM(impressions), 0) as impressions,
            IFNULL(SUM(clicks), 0) as clicks,
            ROUND(IFNULL(SUM(cost), 0), 2) as spend,
            ROUND(IFNULL(SUM(sales), 0), 2) as sales14d,
            ROUND(IFNULL((SUM(sales)/SUM(cost)), 0), 2) as RoAS,
            ROUND(IFNULL((SUM(sales)/SUM(cost))*100, 0), 2) as RoAS_per,
            ROUND(IFNULL((SUM(cost)/SUM(sales))*100, 0), 2) as ACoS,
            ROUND(IFNULL((SUM(sales)/SUM(clicks)), 0), 2) as SPC,
            ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) as CPC,
            ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) as CPM,
            ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) as SPM,
            ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) as CTR
            FROM sd_campaigns_report
            WHERE report_date >= '{$this->start_date}' AND report_date <= '{$this->end_date}' AND marketplace_id = '{$this->marketplace_id}'
            GROUP BY campaign_id
            ")->queryAll();

            $dbConnection->close();
        }

        $allCampaignReportData = ArrayHelper::merge($spCampaignReport, $sbCampaignReport, $sdCampaignReport);
        $allCampaignData = array_column($allCampaignReportData, null, 'campaign_id');

        if(!empty($allCampaigns)) {
            foreach ($allCampaigns as $item) {
                $campaign = isset($allCampaignData[$item['campaign_id']]) ? $allCampaignData[$item['campaign_id']] : [];
                if(empty($campaign)) {
                    $campaign = [
                        'impressions' => 0,
                        'clicks' => 0,
                        'spend' => 0,
                        'sales14d' => 0,
                        'RoAS' => 0,
                        'RoAS_per' => 0,
                        'ACoS' => 0,
                        'SPC' => 0,
                        'CPC' => 0,
                        'CPM' => 0,
                        'SPM' => 0,
                        'CTR' => 0
                    ];
                }
                $allData[] = ArrayHelper::merge($item, $campaign);
            }
        }
        return $allData;
    }
}
