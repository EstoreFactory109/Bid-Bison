<?php

namespace app\modules\advertising\models;

use app\components\DateHelper;
use app\components\LogHelper;
use app\models\DbConnection;
use app\models\UserCredentials;
use app\modules\advertising\models\SpTargetingReport;
use app\modules\advertising\models\SbTargetingReport;
use app\modules\advertising\models\SdTargetingReport;
use app\modules\advertising\models\StTargetingReport;
use app\modules\report\models\OrderReportData;
use Yii;
use yii\base\Model;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;

/**
 * Class Dashboard
 * @package app\modules\advertising\models
 * @author <GAMITG>
 */
class Dashboard extends Model
{
    public $start_date, $end_date, $match_type, $advertising_type, $metrics, $logHelperObj,
        $marketplace_id, $prev_start_date, $prev_end_date;

    public function __construct($config = [])
    {
        $this->logHelperObj = (new LogHelper());
        parent::__construct($config);
    }

    public function rules()
    {
        return [
            [['start_date', 'end_date', 'match_type', 'advertising_type', 'metrics', 'marketplace_id', 'prev_start_date', 'prev_end_date'], 'safe'],
        ];
    }

    /**
     * get dashboard analytic data
     * @throws \yii\db\Exception
     */
    public function getDashboardAnalyticsData()
    {
        try {
            return $this->getAdvertisingAllData();
        } catch (\Exception $e) {
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            if ($loggedUser) {
                $this->logHelperObj->userSystemLog($loggedUser, 'Get Dashboard Analytics Data', "Error", $e->getCode(), $e);
            } else {
                $this->logHelperObj->adminSystemLog(null, 'Get Dashboard Analytics Data', "Error", $e->getCode(), $e);
            }
            return [];
        }
    }

    /**
     * get dashboard performance metric data
     * @return array|int[]
     * @throws \yii\db\Exception
     */
    public function getDashboardPerformanceMetricsData()
    {
        try {
            return $this->getAdvertisingPerformanceData();
        } catch (\Exception $e) {
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            if ($loggedUser) {
                $this->logHelperObj->userSystemLog($loggedUser, 'Get Dashboard Analytics Data', "Error", $e->getCode(), $e);
            } else {
                $this->logHelperObj->adminSystemLog(null, 'Get Dashboard Analytics Data', "Error", $e->getCode(), $e);
            }
            return [];
        }
    }

    /**
     * get dashboard active campaigns data
     * @return array|array[]
     * @throws \yii\db\Exception
     */
    public function getDashboardActiveCampaignsData()
    {
        try {
            return $this->getActiveCampaignsData();
        } catch (\Exception $e) {
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            if ($loggedUser) {
                $this->logHelperObj->userSystemLog($loggedUser, 'Get Dashboard Analytics Data', "Error", $e->getCode(), $e);
            } else {
                $this->logHelperObj->adminSystemLog(null, 'Get Dashboard Analytics Data', "Error", $e->getCode(), $e);
            }
            return [];
        }
    }

    /**
     * get daily performance trend data
     * @return array
     * @throws \yii\db\Exception
     */
    public function getDailyPerformanceTrend()
    {
        try {
            return $this->getDailyPerformanceTrendGraphData();
        } catch (\Exception $e) {
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            if ($loggedUser) {
                $this->logHelperObj->userSystemLog($loggedUser, 'Get Dashboard Analytics Data', "Error", $e->getCode(), $e);
            } else {
                $this->logHelperObj->adminSystemLog(null, 'Get Dashboard Analytics Data', "Error", $e->getCode(), $e);
            }
            return [];
        }
    }

    /**
     * get all active campaigns count details
     * @return array|array[]
     * @throws \yii\db\Exception
     */
    protected function getActiveCampaignsData()
    {
        try {
            $startDate = $this->start_date;
            $endDate = $this->end_date;
            $prevStartDate = (!empty($this->prev_start_date)) ? $this->prev_start_date : $this->start_date;
            $prevEndDate = (!empty($this->prev_end_date)) ? $this->prev_end_date : $this->end_date;
            $advertisingType = $this->advertising_type;
            $marketplaceId = $this->marketplace_id;
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            $loggedUserDb = ($loggedUser) ? $loggedUser['db_name'] : null;
            if ($loggedUserDb) {
                $selectedAdvertisingTypeList = ($advertisingType) ? explode(",", $advertisingType) : null;
                $spData = $sbData = $sbvData = $sdData = $stData = [];
                $spPrevData = $sbPrevData = $sbvPrevData = $sdPrevData = $stPrevData = [];
                if (($selectedAdvertisingTypeList && in_array("SP", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                    // SpCampaignsReport::setDb($loggedUserDb);
                    // $spDataQ = SpCampaignsReport::find()
                    //     ->select([
                    //         'report_date',
                    //         'campaign_name',
                    //         'campaign_status',
                    //         'COUNT(DISTINCT campaign_name) AS campaign_count'
                    //     ]);
                    // $spDataQ->andWhere(['campaign_status' => 'ENABLED']); // fetch only active/enabled campaigns
                    // $spDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                    // $spDataPreQ = clone $spDataQ;
                    // $spDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    // $spDataPreQ->andFilterWhere(['BETWEEN', 'report_date', $prevStartDate, $prevEndDate]);
                    // $spData = $spDataQ->groupBy(['campaign_name'])->asArray()->all();
                    // $spPrevData = $spDataPreQ->groupBy(['campaign_name'])->asArray()->all();

                    SpTargetingReport::setDb($loggedUserDb);
                    $spDataQ = SpTargetingReport::find()
                        ->select([
                            'report_date',
                            'campaign_name',
                            'campaign_status',
                            'COUNT(DISTINCT campaign_name) AS campaign_count',
                            'campaign_id'
                        ]);
                    $spDataQ->andWhere(['campaign_status' => 'ENABLED']); // fetch only active/enabled campaigns
                    $spDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                    $spDataPreQ = clone $spDataQ;
                    $spDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    $spDataPreQ->andFilterWhere(['BETWEEN', 'report_date', $prevStartDate, $prevEndDate]);
                    $spData = $spDataQ->groupBy(['campaign_id'])->asArray()->all();
                    $spPrevData = $spDataPreQ->groupBy(['campaign_id'])->asArray()->all();
                }
                if (($selectedAdvertisingTypeList && in_array("SB", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                    SbTargetingReport::setDb($loggedUserDb);
                    $sbDataQ = SbTargetingReport::find()
                        ->select([
                            'report_date',
                            'campaign_id',
                            'campaign_name',
                            'campaign_status',
                            'COUNT(DISTINCT campaign_name) AS campaign_count',
                        ]);
                    $sbDataQ->andWhere(['campaign_status' => 'ENABLED']); // fetch only active/enabled campaigns
                    $sbDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                    $sbDataPreQ = clone $sbDataQ;
                    $sbDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    $sbDataPreQ->andFilterWhere(['BETWEEN', 'report_date', $prevStartDate, $prevEndDate]);
                    $sbData = $sbDataQ->groupBy(['campaign_name'])->asArray()->all();
                    $sbPrevData = $sbDataPreQ->groupBy(['campaign_name'])->asArray()->all();
                }
                if (($selectedAdvertisingTypeList && in_array("SBV", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                    SbvCampaignsReport::setDb($loggedUserDb);
                    $sbvDataQ = SbvCampaignsReport::find()
                        ->select([
                            'report_date',
                            'campaign_id',
                            'campaign_name',
                            'campaign_status',
                            'COUNT(DISTINCT campaign_name) AS campaign_count',
                        ]);
                    $sbvDataQ->andWhere(['campaign_status' => 'enabled']); // fetch only active/enabled campaigns
                    $sbvDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                    $sbvDataPreQ = clone $sbvDataQ;
                    $sbvDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    $sbvDataPreQ->andFilterWhere(['BETWEEN', 'report_date', $prevStartDate, $prevEndDate]);
                    $sbvData = $sbvDataQ->groupBy(['campaign_name'])->asArray()->all();
                    $sbvPrevData = $sbvDataPreQ->groupBy(['campaign_name'])->asArray()->all();
                }
                if (($selectedAdvertisingTypeList && in_array("SD", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                    SdTargetingReport::setDb($loggedUserDb);
                    $sdDataQ = SdTargetingReport::find()
                        ->select([
                            'report_date',
                            'campaign_id',
                            'campaign_name',
                            'ad_keyword_status AS campaign_status',
                            'COUNT(DISTINCT campaign_name) AS campaign_count'
                        ]);
                    $sdDataQ->andWhere(['campaign_status' => 'ENABLED']); // fetch only active/enabled campaigns
                    $sdDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                    $sdDataPreQ = clone $sdDataQ;
                    $sdDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    $sdDataPreQ->andFilterWhere(['BETWEEN', 'report_date', $prevStartDate, $prevEndDate]);
                    $sdData = $sdDataQ->groupBy(['campaign_name'])->asArray()->all();
                    $sdPrevData = $sdDataPreQ->groupBy(['campaign_name'])->asArray()->all();
                }
                if (($selectedAdvertisingTypeList && in_array("ST", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                    StTargetingReport::setDb($loggedUserDb);
                    $stDataQ = StTargetingReport::find()
                        ->select([
                            'report_date',
                            'campaign_id',
                            'campaign_name',
                            'campaign_status',
                            'COUNT(DISTINCT campaign_name) AS campaign_count'
                        ]);
                    $stDataQ->andWhere(['campaign_status' => 'ENABLED']); // fetch only active/enabled campaigns
                    $stDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                    $stDataPreQ = clone $stDataQ;
                    $stDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    $stDataPreQ->andFilterWhere(['BETWEEN', 'report_date', $prevStartDate, $prevEndDate]);
                    $stData = $stDataQ->groupBy(['campaign_name'])->asArray()->all();
                    $stPrevData = $stDataPreQ->groupBy(['campaign_name'])->asArray()->all();
                }

                $spCampaignsCurrentCount = array_sum(array_column($spData, 'campaign_count'));
                $sbCampaignsCurrentCount = array_sum(array_column($sbData, 'campaign_count'));
                $sbvCampaignsCurrentCount = array_sum(array_column($sbvData, 'campaign_count'));
                $sdCampaignsCurrentCount = array_sum(array_column($sdData, 'campaign_count'));
                $stCampaignsCurrentCount = array_sum(array_column($stData, 'campaign_count'));

                $spCampaignsPrevCount = array_sum(array_column($spPrevData, 'campaign_count'));
                $sbCampaignsPrevCount = array_sum(array_column($sbPrevData, 'campaign_count'));
                $sbvCampaignsPrevCount = array_sum(array_column($sbvPrevData, 'campaign_count'));
                $sdCampaignsPrevCount = array_sum(array_column($sdPrevData, 'campaign_count'));
                $stCampaignsPrevCount = array_sum(array_column($stPrevData, 'campaign_count'));

                $spCampaignsChange = ($spCampaignsPrevCount) ? round((($spCampaignsCurrentCount - $spCampaignsPrevCount) / $spCampaignsPrevCount) * 100, 2) : 0;
                $sbCampaignsChange = ($sbCampaignsPrevCount) ? round((($sbCampaignsCurrentCount - $sbCampaignsPrevCount) / $sbCampaignsPrevCount) * 100, 2) : 0;
                $sbvCampaignsChange = ($sbvCampaignsPrevCount) ? round((($sbvCampaignsCurrentCount - $sbvCampaignsPrevCount) / $sbvCampaignsPrevCount) * 100, 2) : 0;
                $sdCampaignsChange = ($sdCampaignsPrevCount) ? round((($sdCampaignsCurrentCount - $sdCampaignsPrevCount) / $sdCampaignsPrevCount) * 100, 2) : 0;
                $stCampaignsChange = ($stCampaignsPrevCount) ? round((($stCampaignsCurrentCount - $stCampaignsPrevCount) / $stCampaignsPrevCount) * 100, 2) : 0;

                return [
                    'SP' => [
                        'current_count' => $spCampaignsCurrentCount,
                        'prev_count' => $spCampaignsPrevCount,
                        'change' => $spCampaignsChange
                    ],
                    'SB' => [
                        'current_count' => $sbCampaignsCurrentCount,
                        'prev_count' => $sbCampaignsPrevCount,
                        'change' => $sbCampaignsChange
                    ],
                    'SBV' => [
                        'current_count' => $sbvCampaignsCurrentCount,
                        'prev_count' => $sbvCampaignsPrevCount,
                        'change' => $sbvCampaignsChange
                    ],
                    'SD' => [
                        'current_count' => $sdCampaignsCurrentCount,
                        'prev_count' => $sdCampaignsPrevCount,
                        'change' => $sdCampaignsChange
                    ],
                    'ST' => [
                        'current_count' => $stCampaignsCurrentCount,
                        'prev_count' => $stCampaignsPrevCount,
                        'change' => $stCampaignsChange
                    ],
                ];
            }
            return [];
        } catch (\Exception $e) {
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            if ($loggedUser) {
                $this->logHelperObj->userSystemLog($loggedUser, 'Get Dashboard Active Campaign Data', "Error", $e->getCode(), $e);
            } else {
                $this->logHelperObj->adminSystemLog(null, 'Get Dashboard Active Campaign Data', "Error", $e->getCode(), $e);
            }
            return [];
        }
    }

    /**
     * get daily performance trend graph data
     * @return array|int[]
     * @throws \yii\db\Exception
     */
    protected function getDailyPerformanceTrendGraphData()
    {
        try {
            $startDate = $this->start_date;
            $this->start_date = ($startDate) ? $startDate : date('Y-m-d', strtotime("-1 month"));
            $endDate = $this->end_date;
            $this->end_date = ($endDate) ? $endDate : date('Y-m-d');

            $prevStartDate = $this->prev_start_date;
            $this->prev_start_date = ($prevStartDate) ? $prevStartDate : date('Y-m-d', strtotime("-1 month"));
            $prevEndDate = $this->prev_end_date;
            $this->prev_end_date = ($prevEndDate) ? $prevEndDate : date('Y-m-d');

            $metrics = $this->metrics;
            $metrics = ($metrics) ? explode(",", $metrics) : null;
            //$dateRange = DateHelper::getDateRange($startDate, $endDate);

            $advertisingDateWiseAllData = $this->getAdvertisingPerformanceData(true);
            $advertisingDateWiseData = $advertisingDateWiseAllData['campaignAllData'];
            $advertisingDateWisePrevData = $advertisingDateWiseAllData['campaignAllPrevData'];
            $orderData = $advertisingDateWiseAllData['orderData'];
            $dateWiseOrderData = array_column($orderData, null, 'report_date');
            $advertisingDateWiseTempData = $advertisingAllData = $advertisingAllTempData = $advertisingTempData = [];
            foreach ($advertisingDateWiseData as $row) {
                $advertisingDateWiseTempData[$row['report_date']][] = $row;
            }
            // print_r($advertisingDateWiseTempData);exit;


            foreach ($advertisingDateWiseTempData as $date => $adData) {
                $dateDataCount = count($adData);
                foreach ($adData as $adRow) {
                    if (!isset($advertisingAllTempData[$adRow['report_date']])) {
                        $advertisingAllTempData[$date] = $adRow;
                    } else {
                        if (isset($adRow['impressions'])) {
                            $advertisingAllTempData[$date]['impressions'] += $adRow['impressions'];
                        }
                        if (isset($adRow['clicks'])) {
                            $advertisingAllTempData[$date]['clicks'] += $adRow['clicks'];
                        }
                        if (isset($adRow['unit_ordered'])) {
                            $advertisingAllTempData[$date]['unit_ordered'] += $adRow['unit_ordered'];
                        }
                        if (isset($adRow['sales'])) {
                            $advertisingAllTempData[$date]['sales'] += $adRow['sales'];
                        }
                        if (isset($adRow['spend'])) {
                            $advertisingAllTempData[$date]['spend'] += $adRow['spend'];
                        }
                        if (isset($adRow['CPC'])) {
                            $advertisingAllTempData[$date]['CPC'] += $adRow['CPC'];
                        }
                        if (isset($adRow['CTR'])) {
                            $advertisingAllTempData[$date]['CTR'] += $adRow['CTR'];
                        }
                        if (isset($adRow['CVR'])) {
                            $advertisingAllTempData[$date]['CVR'] += $adRow['CVR'];
                        }
                        if (isset($adRow['ROAS'])) {
                            $advertisingAllTempData[$date]['ROAS'] += $adRow['ROAS'];
                        }
                        if (isset($adRow['ACoS'])) {
                            $advertisingAllTempData[$date]['ACoS'] += $adRow['ACoS'];
                        }
                        if (isset($adRow['ACoS_percentage'])) {
                            $advertisingAllTempData[$date]['ACoS_percentage'] += $adRow['ACoS_percentage'];
                        }
                        if (isset($adRow['ad_sales_percentage'])) {
                            $advertisingAllTempData[$date]['ad_sales_percentage'] += $adRow['ad_sales_percentage'];
                        }
                        $advertisingAllTempData[$date]['date_data_count'] = $dateDataCount;
                    }
                }
            }

            foreach ($advertisingAllTempData as $rDate => $adRow) {
                $advertisingTempData[$rDate] = $adRow;
                if (isset($adRow['ACoS_percentage']) && isset($adRow['date_data_count'])) {
                    $advertisingTempData[$rDate]['ACoS_percentage'] = ($adRow['sales'] > 0) ? round(($adRow['spend'] / $adRow['sales']) * 100, 2) : 0;
                }
                if (isset($adRow['ad_sales_percentage']) && isset($adRow['date_data_count'])) {
                    $advertisingTempData[$rDate]['ad_sales_percentage'] = round($adRow['ad_sales_percentage'] / $adRow['date_data_count'], 2);
                }
                if (isset($adRow['ROAS'])) {
                    $advertisingTempData[$rDate]['ROAS'] = round($adRow['ROAS'], 2);
                }
                $orderSales = (isset($dateWiseOrderData[$rDate])) ? $dateWiseOrderData[$rDate]['sales'] : 0;
                if ($orderSales) {
                    $totalSales = $adRow['sales'] + $orderSales;
                    $advertisingTempData[$rDate]['TACoS'] = ($totalSales > 0) ? round($adRow['spend'] / $totalSales, 2) : 0;
                }
            }
            $advertisingTempData = array_values($this->array_change_key_case_recursive($advertisingTempData));
            $advertisingAllData = [];
            if ($metrics) {
                $metrics[] = "report_date";
                foreach ($advertisingTempData as $ad) {
                    $advertisingAllData[] = array_intersect_key($ad, array_flip($metrics));
                }
            } else {
                $advertisingAllData = $advertisingTempData;
            }

            $advertisingDateWiseTempPrevData = $advertisingAllPrevData = $advertisingAllTempPrevData = $advertisingTempPrevData = [];
            foreach ($advertisingDateWisePrevData as $rowPrev) {
                $advertisingDateWiseTempPrevData[$rowPrev['report_date']][] = $rowPrev;
            }
            foreach ($advertisingDateWiseTempPrevData as $date => $adData) {
                $dateDataCount = count($adData);
                foreach ($adData as $adRow) {
                    if (!isset($advertisingAllTempPrevData[$adRow['report_date']])) {
                        $advertisingAllTempPrevData[$date] = $adRow;
                    } else {
                        if (isset($adRow['impressions'])) {
                            $advertisingAllTempPrevData[$date]['impressions'] += $adRow['impressions'];
                        }
                        if (isset($adRow['clicks'])) {
                            $advertisingAllTempPrevData[$date]['clicks'] += $adRow['clicks'];
                        }
                        if (isset($adRow['unit_ordered'])) {
                            $advertisingAllTempPrevData[$date]['unit_ordered'] += $adRow['unit_ordered'];
                        }
                        if (isset($adRow['sales'])) {
                            $advertisingAllTempPrevData[$date]['sales'] += $adRow['sales'];
                        }
                        if (isset($adRow['spend'])) {
                            $advertisingAllTempPrevData[$date]['spend'] += $adRow['spend'];
                        }
                        if (isset($adRow['CPC'])) {
                            $advertisingAllTempPrevData[$date]['CPC'] += $adRow['CPC'];
                        }
                        if (isset($adRow['CTR'])) {
                            $advertisingAllTempPrevData[$date]['CTR'] += $adRow['CTR'];
                        }
                        if (isset($adRow['CVR'])) {
                            $advertisingAllTempPrevData[$date]['CVR'] += $adRow['CVR'];
                        }
                        if (isset($adRow['ROAS'])) {
                            $advertisingAllTempPrevData[$date]['ROAS'] += $adRow['ROAS'];
                        }
                        if (isset($adRow['ACoS'])) {
                            $advertisingAllTempPrevData[$date]['ACoS'] += $adRow['ACoS'];
                        }
                        if (isset($adRow['ACoS_percentage'])) {
                            $advertisingAllTempPrevData[$date]['ACoS_percentage'] += $adRow['ACoS_percentage'];
                        }
                        if (isset($adRow['ad_sales_percentage'])) {
                            $advertisingAllTempPrevData[$date]['ad_sales_percentage'] += $adRow['ad_sales_percentage'];
                        }
                        $advertisingAllTempPrevData[$date]['date_data_count'] = $dateDataCount;
                    }
                }
            }

            foreach ($advertisingAllTempPrevData as $rDate => $adRow) {
                $advertisingTempPrevData[$rDate] = $adRow;
                if (isset($adRow['ACoS_percentage']) && isset($adRow['date_data_count'])) {
                    $advertisingTempPrevData[$rDate]['ACoS_percentage'] = ($adRow['sales'] > 0) ? round(($adRow['spend'] / $adRow['sales']) * 100, 2) : 0;
                }
                if (isset($adRow['ad_sales_percentage']) && isset($adRow['date_data_count'])) {
                    $advertisingTempPrevData[$rDate]['ad_sales_percentage'] = round($adRow['ad_sales_percentage'] / $adRow['date_data_count'], 2);
                }
                if (isset($adRow['ROAS'])) {
                    $advertisingTempPrevData[$rDate]['ROAS'] = round($adRow['ROAS'], 2);
                }
                $orderSales = (isset($dateWiseOrderData[$rDate])) ? $dateWiseOrderData[$rDate]['sales'] : 0;
                if ($orderSales) {
                    $totalSales = $adRow['sales'] + $orderSales;
                    $advertisingTempPrevData[$rDate]['TACoS'] = ($totalSales > 0) ? round($adRow['spend'] / $totalSales, 2) : 0;
                }
            }
            $advertisingTempPrevData = array_values($this->array_change_key_case_recursive($advertisingTempPrevData));
            $advertisingAllPrevData = [];
            if ($metrics) {
                $metrics[] = "report_date";
                foreach ($advertisingTempPrevData as $ad) {
                    $advertisingAllPrevData[] = array_intersect_key($ad, array_flip($metrics));
                }
            } else {
                $advertisingAllPrevData = $advertisingTempPrevData;
            }

            return ['advertising_all_data' => $advertisingAllData, 'advertising_all_prev_data' => $advertisingAllPrevData];
        } catch (\Exception $e) {
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            if ($loggedUser) {
                $this->logHelperObj->userSystemLog($loggedUser, 'Get Dashboard Daily Performance Trend Data', "Error", $e->getCode(), $e);
            } else {
                $this->logHelperObj->adminSystemLog(null, 'Get Dashboard Daily Performance Trend Data', "Error", $e->getCode(), $e);
            }
            return [];
        }
    }

    /**
     * convert keys to lower case keys in a multidimensional array
     * @param $arr
     * @return array|array[]
     */
    protected function array_change_key_case_recursive($arr)
    {
        return array_map(function ($item) {
            if (is_array($item))
                $item = $this->array_change_key_case_recursive($item);
            return $item;
        }, array_change_key_case($arr));
    }

    /**
     * get advertising performance data
     * @param false $isGraph
     * @param null $type
     * @return array|int[]
     * @throws \yii\db\Exception
     */
    protected function getAdvertisingPerformanceData($isGraph = false, $type = null)
    {
        try {
            $startDate = $this->start_date;
            $endDate = $this->end_date;
            $prevStartDate = (!empty($this->prev_start_date)) ? $this->prev_start_date : $this->start_date;
            $prevEndDate = (!empty($this->prev_end_date)) ? $this->prev_end_date : $this->end_date;
            $advertisingType = $this->advertising_type;
            $marketplaceId = $this->marketplace_id;
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            $loggedUserDb = ($loggedUser) ? $loggedUser['db_name'] : null;
            $spends = $sales = $acos = $clicks = $orders = $cvr = $cpc = $spc = $ctr = 0;
            $prevSpends = $prevSales = $prevAcos = $prevClicks = $prevOrders = $prevCvr = $prevCpc = $prevSpc = $prevCtr = 0;
            $spendsChange = $salesChange = $acosChange = $clicksChange = $ordersChange = $cvrChange = $cpcChange = $spcChange = $ctrChange = 0;
            $campaignAllData = $orderData = $campaignAllPrevData = [];
            if ($loggedUserDb) {
                $selectedAdvertisingTypeList = ($advertisingType) ? explode(",", $advertisingType) : null;
                $spData = $sbData = $sbvData = $sdData = [];
                $spPrevData = $sbPrevData = $sbvPrevData = $sdPrevData = [];
                if (($selectedAdvertisingTypeList && in_array("SP", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                    // SpCampaignsReport::setDb($loggedUserDb);
                    // $spDataQ = SpCampaignsReport::find()
                    //     ->select([
                    //         'report_date',
                    //         'campaign_name',
                    //         'campaign_id',
                    //         'campaign_status',
                    //         'IFNULL(SUM(impressions), 0) AS impressions',
                    //         'IFNULL(SUM(clicks), 0) AS clicks',
                    //         'IFNULL(SUM(purchases7d), 0) AS unit_ordered',
                    //         'ROUND(IFNULL(SUM(sales7d), 0), 2) AS sales',
                    //         'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                    //         'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS CPC', // cost per click
                    //         'ROUND(IFNULL((SUM(sales7d)/SUM(clicks)), 0), 2) AS SPC', // sales per click
                    //         'ROUND(IFNULL((SUM(clicks)/SUM(impressions))*100, 0), 2) AS CTR', // click through rate
                    //         'ROUND(IFNULL((SUM(purchases7d)/SUM(clicks))*100, 0), 2) AS CVR',
                    //         'ROUND(IFNULL((SUM(sales7d)/SUM(cost)), 0), 2) AS ROAS',
                    //         'ROUND(IFNULL((SUM(cost)/SUM(sales7d))*100, 0), 2) AS ACoS',
                    //         'ROUND(IFNULL((SUM(cost)/SUM(sales7d))*100, 0), 2) AS ACoS_percentage',
                    //         'ROUND(IFNULL(SUM(sales7d)/100, 0), 2) AS ad_sales_percentage',
                    //     ]);
                    // $spDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                    // $spDataPreQ = clone $spDataQ;
                    // $spDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    // $spDataPreQ->andFilterWhere(['BETWEEN', 'report_date', $prevStartDate, $prevEndDate]);
                    // if ($isGraph) {
                    //     $spDataQ->groupBy(['report_date']);
                    //     $spDataPreQ->groupBy(['report_date']);
                    // } elseif ($type == 'active_campaign_data') {
                    //     $spDataQ->groupBy(['campaign_name']);
                    // }
                    // $spData = $spDataQ->orderBy(['report_date' => SORT_ASC])->asArray()->all();
                    // $spPrevData = $spDataPreQ->orderBy(['report_date' => SORT_ASC])->asArray()->all();

                    SpTargetingReport::setDb($loggedUserDb);
                    $spDataQ = SpTargetingReport::find()
                        ->select([
                            'report_date',
                            'campaign_name',
                            'campaign_id',
                            'campaign_status',
                            'IFNULL(SUM(impressions), 0) AS impressions',
                            'IFNULL(SUM(clicks), 0) AS clicks',
                            'IFNULL(SUM(purchases7d), 0) AS unit_ordered',
                            'ROUND(IFNULL(SUM(sales7d), 0), 2) AS sales',
                            'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                            'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS CPC', // cost per click
                            'ROUND(IFNULL((SUM(sales7d)/SUM(clicks)), 0), 2) AS SPC', // sales per click
                            'ROUND(IFNULL((SUM(clicks)/SUM(impressions))*100, 0), 2) AS CTR', // click through rate
                            'ROUND(IFNULL((SUM(purchases7d)/SUM(clicks))*100, 0), 2) AS CVR',
                            'ROUND(IFNULL((SUM(sales7d)/SUM(cost)), 0), 2) AS ROAS',
                            'ROUND(IFNULL((SUM(cost)/SUM(sales7d))*100, 0), 2) AS ACoS',
                            'ROUND(IFNULL((SUM(cost)/SUM(sales7d))*100, 0), 2) AS ACoS_percentage',
                            'ROUND(IFNULL(SUM(sales7d)/100, 0), 2) AS ad_sales_percentage',
                        ]);
                    $spDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                    $spDataPreQ = clone $spDataQ;
                    $spDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    $spDataPreQ->andFilterWhere(['BETWEEN', 'report_date', $prevStartDate, $prevEndDate]);
                    if ($isGraph) {
                        $spDataQ->groupBy(['report_date']);
                        $spDataPreQ->groupBy(['report_date']);
                    } elseif ($type == 'active_campaign_data') {
                        $spDataQ->groupBy(['campaign_id']);
                    }
                    $spData = $spDataQ->orderBy(['report_date' => SORT_ASC])->asArray()->all();
                    $spPrevData = $spDataPreQ->orderBy(['report_date' => SORT_ASC])->asArray()->all();
                }
                if (($selectedAdvertisingTypeList && in_array("SB", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                    SbTargetingReport::setDb($loggedUserDb);
                    $sbDataQ = SbTargetingReport::find()
                        ->select([
                            'report_date',
                            'campaign_id',
                            'campaign_name',
                            'campaign_status',
                            'IFNULL(SUM(impressions), 0) AS impressions',
                            'IFNULL(SUM(clicks), 0) AS clicks',
                            'IFNULL(SUM(units_sold), 0) AS unit_ordered',
                            'ROUND(IFNULL(SUM(sales), 0), 2) AS sales',
                            'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                            'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS CPC', // cost per click
                            'ROUND(IFNULL((SUM(sales)/SUM(clicks)), 0), 2) AS SPC', // sales per click
                            'ROUND(IFNULL((SUM(clicks)/SUM(impressions))*100, 0), 2) AS CTR', // click through rate
                            'ROUND(IFNULL((SUM(purchases)/SUM(clicks))*100, 0), 2) AS CVR', // conversion_rate
                            'ROUND(IFNULL((SUM(sales)/SUM(cost)), 0), 2) AS ROAS',
                            'ROUND(IFNULL((SUM(cost)/SUM(sales))*100, 0), 2) AS ACoS',
                            'ROUND(IFNULL((SUM(cost)/SUM(sales))*100, 0), 2) AS ACoS_percentage',
                            'ROUND(IFNULL(SUM(sales)/100, 0), 2) AS ad_sales_percentage',
                        ]);
                    $sbDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                    $sbDataPreQ = clone $sbDataQ;
                    $sbDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    $sbDataPreQ->andFilterWhere(['BETWEEN', 'report_date', $prevStartDate, $prevEndDate]);
                    if ($isGraph) {
                        $sbDataQ->groupBy(['report_date']);
                        $sbDataPreQ->groupBy(['report_date']);
                    } elseif ($type == 'active_campaign_data') {
                        $sbDataQ->groupBy(['campaign_name']);
                    }
                    $sbData = $sbDataQ->orderBy(['report_date' => SORT_ASC])->asArray()->all();
                    $sbPrevData = $sbDataPreQ->orderBy(['report_date' => SORT_ASC])->asArray()->all();
                }
                if (($selectedAdvertisingTypeList && in_array("SD", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                    SdTargetingReport::setDb($loggedUserDb);
                    $sdDataQ = SdTargetingReport::find()
                        ->select([
                            'report_date',
                            'campaign_id',
                            'campaign_name',
                            'ad_keyword_status AS campaign_status',
                            'IFNULL(SUM(impressions), 0) AS impressions',
                            'IFNULL(SUM(clicks), 0) AS clicks',
                            'IFNULL(SUM(units_sold), 0) AS unit_ordered',
                            'ROUND(IFNULL(SUM(sales), 0), 2) AS sales',
                            'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                            'ROUND(IFNULL((SUM(cost)/SUM(units_sold)), 0), 2) AS CPO',
                            'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS CPC', // cost per click
                            'ROUND(IFNULL((SUM(sales)/SUM(clicks)), 0), 2) AS SPC', // sales per click
                            'ROUND(IFNULL((SUM(clicks)/SUM(impressions))*100, 0), 2) AS CTR', // click through rate
                            'ROUND(IFNULL((SUM(purchases)/SUM(clicks))*100, 0), 2) AS CVR', // conversion_rate
                            'ROUND(IFNULL((SUM(sales)/SUM(cost)), 0), 2) AS ROAS',
                            'ROUND(IFNULL((SUM(cost)/SUM(sales))*100, 0), 2) AS ACoS',
                            'ROUND(IFNULL((SUM(cost)/SUM(sales))*100, 0), 2) AS ACoS_percentage',
                            'ROUND(IFNULL(SUM(sales)/100, 0), 2) AS ad_sales_percentage',
                        ]);
                    $sdDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                    $sdDataPreQ = clone $sdDataQ;
                    $sdDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    $sdDataPreQ->andFilterWhere(['BETWEEN', 'report_date', $prevStartDate, $prevEndDate]);
                    if ($isGraph) {
                        $sdDataQ->groupBy(['report_date']);
                        $sdDataPreQ->groupBy(['report_date']);
                    } elseif ($type == 'active_campaign_data') {
                        $sdDataQ->groupBy(['campaign_name']);
                    }
                    $sdData = $sdDataQ->orderBy(['report_date' => SORT_ASC])->asArray()->all();
                    $sdPrevData = $sdDataPreQ->orderBy(['report_date' => SORT_ASC])->asArray()->all();
                }

                // Order Report Data
                OrderReportData::setDb($loggedUserDb);
                $orderDataQ = OrderReportData::find()
                    ->select([
                        'purchase_date_n as report_date',
                        'ROUND(IFNULL(SUM(item_price), 0), 2) AS sales'
                    ]);
                $orderDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                $orderDataPreQ = clone $orderDataQ;
                $orderDataQ->andFilterWhere(['BETWEEN', 'purchase_date_n', $startDate, $endDate]);
                $orderDataPreQ->andFilterWhere(['BETWEEN', 'purchase_date_n', $prevStartDate, $prevEndDate]);
                if ($isGraph) {
                    $orderDataQ->groupBy(['purchase_date_n']);
                }
                $orderData = $orderDataQ->orderBy(['report_date' => SORT_ASC])->asArray()->all();
                $orderPrevData = $orderDataPreQ->orderBy(['report_date' => SORT_ASC])->asArray()->all();


                $campaignAllData = ArrayHelper::merge($spData, $sbData, $sdData);
                $campaignAllPrevData = ArrayHelper::merge($spPrevData, $sbPrevData, $sdPrevData);

                usort($campaignAllData, function ($a, $b) {
                    return $a['report_date'] <=> $b['report_date'];
                });
                usort($campaignAllPrevData, function ($a, $b) {
                    return $a['report_date'] <=> $b['report_date'];
                });
                $valueCount = count(array_column($campaignAllData, 'spend'));
                $spends = round((array_sum(array_column($campaignAllData, 'spend'))), 2);
                $sales = round((array_sum(array_column($campaignAllData, 'sales'))), 2);
                $orderSales = round((array_sum(array_column($orderData, 'sales'))), 2);
                $totalSales = $orderSales + $sales;
                //$acos = ($valueCount > 0) ? round((array_sum(array_column($campaignAllData, 'ACoS_percentage'))/$valueCount), 2) : 0;
                $acos = ($sales > 0) ? round(($spends / $sales) * 100, 2) : 0;
                $tacos = ($totalSales > 0) ? round(($spends / $totalSales) * 100, 2) : 0;

                $clicks = array_sum(array_column($campaignAllData, 'clicks'));
                $orders = array_sum(array_column($campaignAllData, 'unit_ordered'));
                $cvr = ($valueCount > 0) ? round((array_sum(array_column($campaignAllData, 'CVR'))), 2) : 0;
                $cpc = ($valueCount > 0) ? round((array_sum(array_column($campaignAllData, 'CPC'))), 2) : 0;
                $spc = ($valueCount > 0) ? round((array_sum(array_column($campaignAllData, 'SPC'))), 2) : 0;
                $ctr = ($valueCount > 0) ? round((array_sum(array_column($campaignAllData, 'CTR'))), 2) : 0;

                $prevValueCount = count(array_column($campaignAllPrevData, 'spend'));
                $prevSpends = round((array_sum(array_column($campaignAllPrevData, 'spend'))), 2);
                $prevSales = round((array_sum(array_column($campaignAllPrevData, 'sales'))), 2);
                $prevOrderSales = round((array_sum(array_column($orderPrevData, 'sales'))), 2);

                $preTotalSales = $prevOrderSales + $prevSales;

                //$prevAcos = ($prevValueCount > 0) ? round((array_sum(array_column($campaignAllPrevData, 'ACoS_percentage'))/$prevValueCount), 2) : 0;
                $prevAcos = ($prevSales > 0) ? round(($prevSpends / $prevSales) * 100, 2) : 0;
                $prevTAcos = ($preTotalSales > 0) ? round(($prevSpends / $preTotalSales) * 100, 2) : 0;

                $prevClicks = array_sum(array_column($campaignAllPrevData, 'clicks'));
                $prevOrders = array_sum(array_column($campaignAllPrevData, 'unit_ordered'));
                $prevCvr = ($prevValueCount > 0) ? round((array_sum(array_column($campaignAllPrevData, 'CVR'))), 2) : 0;
                $prevCpc = ($prevValueCount > 0) ? round((array_sum(array_column($campaignAllPrevData, 'CPC'))), 2) : 0;
                $prevSpc = ($prevValueCount > 0) ? round((array_sum(array_column($campaignAllPrevData, 'SPC'))), 2) : 0;
                $prevCtr = ($prevValueCount > 0) ? round((array_sum(array_column($campaignAllPrevData, 'CTR'))), 2) : 0;

                $spendsChange = ($prevSpends) ? round((($spends - $prevSpends) / $prevSpends) * 100, 2) : 0;
                $salesChange = ($prevSales) ? round((($sales - $prevSales) / $prevSales) * 100, 2) : 0;
                $totalSalesChange = ($preTotalSales) ? round((($totalSales - $preTotalSales) / $preTotalSales) * 100, 2) : 0;
                $acosChange = ($prevAcos) ? round((($acos - $prevAcos) / $prevAcos) * 100, 2) : 0;
                $tacosChange = ($prevTAcos) ? round((($tacos - $prevTAcos) / $prevTAcos) * 100, 2) : 0;

                $clicksChange = ($prevClicks) ? round((($clicks - $prevClicks) / $prevClicks) * 100, 2) : 0;
                $ordersChange = ($prevOrders) ? round((($orders - $prevOrders) / $prevOrders) * 100, 2) : 0;
                $cvrChange = ($prevCvr) ? round((($cvr - $prevCvr) / $prevCvr) * 100, 2) : 0;
                $cpcChange = ($prevCpc) ? round((($cpc - $prevCpc) / $prevCpc) * 100, 2) : 0;
                $spcChange = ($prevSpc) ? round((($spc - $prevSpc) / $prevSpc) * 100, 2) : 0;
                $ctrChange = ($prevCtr) ? round((($ctr - $prevCtr) / $prevCtr) * 100, 2) : 0;
            }
            if ($isGraph || $type) {
                return ['campaignAllData' => $campaignAllData, 'orderData' => $orderData, 'campaignAllPrevData' => $campaignAllPrevData];
            }

            return [
                'spend' => [
                    'current' => $spends,
                    'prev' => $prevSpends,
                    'change_percentage' => $spendsChange
                ],
                'sales' => [
                    'current' => $sales,
                    'prev' => $prevSales,
                    'change_percentage' => $salesChange
                ],
                'total_sales' => [
                    'current' => $totalSales,
                    'prev' => $preTotalSales,
                    'change_percentage' => $totalSalesChange
                ],
                'acos' => [
                    'current' => $acos,
                    'prev' => $prevAcos,
                    'change_percentage' => $acosChange
                ],
                'tacos' => [
                    'current' => $tacos,
                    'prev' => $prevTAcos,
                    'change_percentage' => $tacosChange
                ],
                'clicks' => [
                    'current' => $clicks,
                    'prev' => $prevClicks,
                    'change_percentage' => $clicksChange
                ],
                'orders' => [
                    'current' => $orders,
                    'prev' => $prevOrders,
                    'change_percentage' => $ordersChange
                ],
                'cvr' => [
                    'current' => $cvr,
                    'prev' => $prevCvr,
                    'change_percentage' => $cvrChange
                ],
                'cpc' => [
                    'current' => $cpc,
                    'prev' => $prevCpc,
                    'change_percentage' => $cpcChange
                ],
                'spc' => [
                    'current' => $spc,
                    'prev' => $prevSpc,
                    'change_percentage' => $spcChange
                ],
                'ctr' => [
                    'current' => $ctr,
                    'prev' => $prevCtr,
                    'change_percentage' => $ctrChange
                ],
            ];
        } catch (\Exception $e) {
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            if ($loggedUser) {
                $this->logHelperObj->userSystemLog($loggedUser, 'Get Dashboard Performance Data', "Error", $e->getCode(), $e);
            } else {
                $this->logHelperObj->adminSystemLog(null, 'Get Dashboard Performance Data', "Error", $e->getCode(), $e);
            }
            if ($isGraph) {
                return [];
            }
            return [
                'spend' => [
                    'current' => 0,
                    'prev' => 0,
                    'change_percentage' => 0
                ],
                'sales' => [
                    'current' => 0,
                    'prev' => 0,
                    'change_percentage' => 0
                ],
                'acos' => [
                    'current' => 0,
                    'prev' => 0,
                    'change_percentage' => 0
                ],
                'clicks' => [
                    'current' => 0,
                    'prev' => 0,
                    'change_percentage' => 0
                ],
                'orders' => [
                    'current' => 0,
                    'prev' => 0,
                    'change_percentage' => 0
                ],
                'cvr' => [
                    'current' => 0,
                    'prev' => 0,
                    'change_percentage' => 0
                ],
                'cpc' => [
                    'current' => 0,
                    'prev' => 0,
                    'change_percentage' => 0
                ],
                'spc' => [
                    'current' => 0,
                    'prev' => 0,
                    'change_percentage' => 0
                ],
                'ctr' => [
                    'current' => 0,
                    'prev' => 0,
                    'change_percentage' => 0
                ],
            ];
        }
    }

    /**
     * get advertising all data
     * @return array|false
     * @throws \yii\db\Exception
     */
    protected function getAdvertisingAllData()
    {
        try {
            $startDate = $this->start_date;
            $endDate = $this->end_date;
            $prevStartDate = (!empty($this->prev_start_date)) ? $this->prev_start_date : $this->start_date;
            $prevEndDate = (!empty($this->prev_end_date)) ? $this->prev_end_date : $this->end_date;
            $matchType = $this->match_type;
            $marketplaceId = $this->marketplace_id;
            $matchType = ($matchType) ? explode(",", $matchType) : null;
            $advertisingType = $this->advertising_type;
            $metrics = $this->metrics;
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            $loggedUserDb = ($loggedUser) ? $loggedUser['db_name'] : null;
            if ($loggedUserDb) {
                $selectedAdvertisingTypeList = ($advertisingType) ? explode(",", $advertisingType) : null;
                $spData = $sbData = $sdData = $stData = [];
                $spPrevData = $sbPrevData = $sdPrevData = $stPrevData = [];
                $spGraphData = $sbGraphData = $sdGraphData = $stGraphData = [];
                $spGraphPrevData = $sbGraphPrevData = $sdGraphPrevData = $stGraphPrevData = [];
                if (($selectedAdvertisingTypeList && in_array("SP", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                    SpTargetingReport::setDb($loggedUserDb);
                    $spDataQ = SpTargetingReport::find()
                        ->select([
                            'report_date',
                            'match_type',
                            'IFNULL(SUM(impressions), 0) AS impressions',
                            'IFNULL(SUM(clicks), 0) AS clicks',
                            'IFNULL(SUM(purchases7d), 0) AS unit_ordered',
                            'ROUND(IFNULL(SUM(sales7d), 0), 2) AS sales',
                            'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                            'ROUND(IFNULL((SUM(cost)/SUM(purchases7d)), 0), 2) AS CPO',
                            'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS CPC',
                            'ROUND(IFNULL((SUM(sales7d)/SUM(cost)), 0), 2) AS ROAS',
                            'ROUND(IFNULL((SUM(cost)/SUM(sales7d)), 0), 2) AS ACoS',
                            'ROUND(IFNULL((SUM(cost)/SUM(sales7d))*100, 0), 2) AS ACoS_percentage',
                        ]);
                    $spDataQ->andFilterWhere(['match_type' => $matchType]);
                    $spDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);

                    $spDataPrevQ = clone $spDataQ;
                    $spDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    $spData = $spDataQ->groupBy(['match_type'])->asArray()->all();
                    $spGraphData = $spDataQ->groupBy(['report_date'])->orderBy(['report_date' => SORT_DESC])->asArray()->all();

                    $spDataPrevQ->andFilterWhere(['BETWEEN', 'report_date', $prevStartDate, $prevEndDate]);
                    $spPrevData = $spDataPrevQ->groupBy(['match_type'])->asArray()->all();
                    $spGraphPrevData = $spDataPrevQ->groupBy(['report_date'])->orderBy(['report_date' => SORT_DESC])->asArray()->all();
                }
                if (($selectedAdvertisingTypeList && in_array("SB", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                    SbTargetingReport::setDb($loggedUserDb);
                    $sbDataQ = SbTargetingReport::find()
                        ->select([
                            'report_date',
                            'match_type',
                            'IFNULL(SUM(impressions), 0) AS impressions',
                            'IFNULL(SUM(clicks), 0) AS clicks',
                            'IFNULL(SUM(purchases), 0) AS unit_ordered',
                            'ROUND(IFNULL(SUM(sales), 0), 2) AS sales',
                            'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                            'ROUND(IFNULL((SUM(cost)/SUM(purchases)), 0), 2) AS CPO',
                            'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS CPC',
                            'ROUND(IFNULL((SUM(sales)/SUM(cost)), 0), 2) AS ROAS',
                            'ROUND(IFNULL((SUM(cost)/SUM(sales)), 0), 2) AS ACoS',
                            'ROUND(IFNULL((SUM(cost)/SUM(sales))*100, 0), 2) AS ACoS_percentage',
                        ]);
                    $sbDataQ->andFilterWhere(['match_type' => $matchType]);
                    $sbDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);

                    $sbDataPrevQ = clone $sbDataQ;
                    $sbDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    $sbData = $sbDataQ->groupBy(['match_type'])->asArray()->all();
                    $sbGraphData = $sbDataQ->groupBy(['report_date'])->orderBy(['report_date' => SORT_DESC])->asArray()->all();

                    $sbDataPrevQ->andFilterWhere(['BETWEEN', 'report_date', $prevStartDate, $prevEndDate]);
                    $sbPrevData = $sbDataPrevQ->groupBy(['match_type'])->asArray()->all();
                    $sbGraphPrevData = $sbDataPrevQ->groupBy(['report_date'])->orderBy(['report_date' => SORT_DESC])->asArray()->all();
                }
                if (($selectedAdvertisingTypeList && in_array("SD", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                    SdTargetingReport::setDb($loggedUserDb);
                    $sdDataQ = SdTargetingReport::find()
                        ->select([
                            'report_date',
                            // 'match_type',
                            'IFNULL(SUM(impressions), 0) AS impressions',
                            'IFNULL(SUM(clicks), 0) AS clicks',
                            'IFNULL(SUM(purchases), 0) AS unit_ordered',
                            'ROUND(IFNULL(SUM(sales), 0), 2) AS sales',
                            'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                            'ROUND(IFNULL((SUM(cost)/SUM(purchases)), 0), 2) AS CPO',
                            'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS CPC',
                            'ROUND(IFNULL((SUM(sales)/SUM(cost)), 0), 2) AS ROAS',
                            'ROUND(IFNULL((SUM(cost)/SUM(sales)), 0), 2) AS ACoS',
                            'ROUND(IFNULL((SUM(cost)/SUM(sales))*100, 0), 2) AS ACoS_percentage',
                        ]);
                    // $sdDataQ->andFilterWhere(['match_type' => $matchType]);
                    $sdDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);

                    $sdDataPrevQ = clone $sdDataQ;
                    $sdDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    // $sdData = $sdDataQ->groupBy(['match_type'])->asArray()->all();
                    $sdGraphData = $sdDataQ->groupBy(['report_date'])->orderBy(['report_date' => SORT_DESC])->asArray()->all();

                    $sdDataPrevQ->andFilterWhere(['BETWEEN', 'report_date', $prevStartDate, $prevEndDate]);
                    // $sdPrevData = $sdDataPrevQ->groupBy(['match_type'])->asArray()->all();
                    $sdPrevData = $sdDataPrevQ->asArray()->all();
                    $sdGraphPrevData = $sdDataPrevQ->groupBy(['report_date'])->orderBy(['report_date' => SORT_DESC])->asArray()->all();
                }

                if (($selectedAdvertisingTypeList && in_array("ST", $selectedAdvertisingTypeList)) || empty($selectedAdvertisingTypeList)) {
                    StTargetingReport::setDb($loggedUserDb);
                    $stDataQ = StTargetingReport::find()
                        ->select([
                            'report_date',
                            'match_type',
                            'IFNULL(SUM(impressions), 0) AS impressions',
                            'IFNULL(SUM(clicks), 0) AS clicks',
                            'IFNULL(SUM(purchases), 0) AS unit_ordered',
                            'ROUND(IFNULL(SUM(sales), 0), 2) AS sales',
                            'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                            'ROUND(IFNULL((SUM(cost)/SUM(purchases)), 0), 2) AS CPO',
                            'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS CPC',
                            'ROUND(IFNULL((SUM(sales)/SUM(cost)), 0), 2) AS ROAS',
                            'ROUND(IFNULL((SUM(cost)/SUM(sales)), 0), 2) AS ACoS',
                            'ROUND(IFNULL((SUM(cost)/SUM(sales))*100, 0), 2) AS ACoS_percentage',
                        ]);
                    $stDataQ->andFilterWhere(['match_type' => $matchType]);
                    $stDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);

                    $stDataPrevQ = clone $stDataQ;
                    $stDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                    $stData = $stDataQ->groupBy(['match_type'])->asArray()->all();
                    $stGraphData = $stDataQ->groupBy(['report_date'])->orderBy(['report_date' => SORT_DESC])->asArray()->all();

                    $stDataPrevQ->andFilterWhere(['BETWEEN', 'report_date', $prevStartDate, $prevEndDate]);
                    $stPrevData = $stDataPrevQ->groupBy(['match_type'])->asArray()->all();
                    $stGraphPrevData = $stDataPrevQ->groupBy(['report_date'])->orderBy(['report_date' => SORT_DESC])->asArray()->all();
                }

                $graphData = ArrayHelper::merge($spGraphData, $sbGraphData, $sdGraphData, $stGraphData);
                $allGraphData = array_reduce($graphData, function ($carry, $item) {
                    $reportDate = isset($item['report_date']) ? $item['report_date'] : null;
                    // Initialize the match type if it doesn't exist in carry
                    if (!isset($carry[$reportDate])) {
                        $carry[$reportDate] = [
                            'impressions' => 0,
                            'clicks' => 0,
                            'unit_ordered' => 0,
                            'sales' => 0,
                            'spend' => 0,
                            'CPO' => 0,
                            'CPC' => 0,
                            'ROAS' => 0,
                            'ACoS' => 0,
                            'ACoS_percentage' => 0,
                        ];
                    }
                    // Add spend to the corresponding match type
                    $carry[$reportDate]['report_date'] = $reportDate;
                    $carry[$reportDate]['impressions'] += round($item['impressions'], 2);
                    $carry[$reportDate]['clicks'] += round($item['clicks'], 2);
                    $carry[$reportDate]['unit_ordered'] += round($item['unit_ordered'], 2);
                    $carry[$reportDate]['sales'] += round($item['sales'], 2);
                    $carry[$reportDate]['spend'] += round($item['spend'], 2);
                    $carry[$reportDate]['CPO'] += round($item['CPO'], 2);
                    $carry[$reportDate]['CPC'] += round($item['CPC'], 2);
                    $carry[$reportDate]['ROAS'] += round($item['ROAS'], 2);
                    $carry[$reportDate]['ACoS'] += round($item['ACoS'], 2);
                    $carry[$reportDate]['ACoS_percentage'] += round($item['ACoS_percentage'], 2);
                    $carry[$reportDate]['ACoS_percentage'] = round($carry[$reportDate]['ACoS_percentage'], 2);
                    return $carry;
                }, []);
                $allGraphData = array_values($allGraphData);

                $graphPrevData = ArrayHelper::merge($spGraphPrevData, $sbGraphPrevData, $sdGraphPrevData, $stGraphPrevData);
                $allGraphPrevData = array_reduce($graphPrevData, function ($carry, $item) {
                    $reportDate = isset($item['report_date']) ? $item['report_date'] : null;
                    // Initialize the match type if it doesn't exist in carry
                    if (!isset($carry[$reportDate])) {
                        $carry[$reportDate] = [
                            'impressions' => 0,
                            'clicks' => 0,
                            'unit_ordered' => 0,
                            'sales' => 0,
                            'spend' => 0,
                            'CPO' => 0,
                            'CPC' => 0,
                            'ROAS' => 0,
                            'ACoS' => 0,
                            'ACoS_percentage' => 0,
                        ];
                    }
                    // Add spend to the corresponding match type
                    $carry[$reportDate]['report_date'] = $reportDate;
                    $carry[$reportDate]['impressions'] += round($item['impressions'], 2);
                    $carry[$reportDate]['clicks'] += round($item['clicks'], 2);
                    $carry[$reportDate]['unit_ordered'] += round($item['unit_ordered'], 2);
                    $carry[$reportDate]['sales'] += round($item['sales'], 2);
                    $carry[$reportDate]['spend'] += round($item['spend'], 2);
                    $carry[$reportDate]['CPO'] += round($item['CPO'], 2);
                    $carry[$reportDate]['CPC'] += round($item['CPC'], 2);
                    $carry[$reportDate]['ROAS'] += round($item['ROAS'], 2);
                    $carry[$reportDate]['ACoS'] += round($item['ACoS'], 2);
                    $carry[$reportDate]['ACoS_percentage'] += round($item['ACoS_percentage'], 2);
                    $carry[$reportDate]['ACoS_percentage'] = round($carry[$reportDate]['ACoS_percentage'], 2);
                    return $carry;
                }, []);
                $allGraphPrevData = array_values($allGraphPrevData);

                $allAdvData = ArrayHelper::merge($spData, $sbData, $sdData, $stData);
                //$matchTypeDataArray = array_column($allAdvData, null, 'match_type');
                $matchTypeDataArray = array_reduce($allAdvData, function ($carry, $item) {
                    $matchType = isset($item['match_type']) ? $item['match_type'] : null;
                    // Initialize the match type if it doesn't exist in carry
                    if (!isset($carry[$matchType])) {
                        $carry[$matchType] = [
                            'sales' => 0,
                            'spend' => 0,
                            'ROAS' => 0,
                            'ACoS_percentage' => 0,
                        ];
                    }
                    // Add spend to the corresponding match type
                    $carry[$matchType]['spend'] += round($item['spend'], 2);
                    $carry[$matchType]['sales'] += round($item['sales'], 2);
                    $carry[$matchType]['ACoS_percentage'] += round($item['ACoS_percentage'], 2);
                    $carry[$matchType]['ROAS'] += round($item['ROAS'], 2);
                    return $carry;
                }, []);
                $totalAdSpends = $totalAdSales = $totalAcos = $totalRoas = $totalSales = [];
                foreach ($matchTypeDataArray as $matchType => $mtd) {
                    $match_type = ucfirst(strtolower($matchType));
                    if (strtoupper($match_type) == "TARGETING_EXPRESSION") {
                        $match_type = "PAT";
                    } elseif (strtoupper($match_type) == "TARGETING_EXPRESSION_PREDEFINED") {
                        $match_type = "Auto";
                    }
                    $totalAdSpends[$match_type] = round($mtd['spend'], 2);
                    $totalAdSales[$match_type] = round($mtd['sales'], 2);
                    $totalAcos[$match_type] = round($mtd['ACoS_percentage'], 2);
                    $totalRoas[$match_type] = round($mtd['ROAS'], 2);
                    $totalSales[$match_type] = round($mtd['sales'], 2); // TODO: update with organic sales
                }
                $allAdSpendsTotal = array_sum($totalAdSpends);
                $allAdSalesTotal = array_sum($totalAdSales);
                $allAdAcosTotal = ($allAdSalesTotal) ? round(($allAdSpendsTotal / $allAdSalesTotal) * 100, 2) : 0;
                $allAdRoasTotal = ($allAdSpendsTotal) ? round(($allAdSalesTotal / $allAdSpendsTotal), 2) : 0;
                $allSalesTotal = array_sum($totalSales);

                $allAdsPerformanceData = [
                    'total_ad_spends' => $totalAdSpends,
                    'total_ad_sales' => $totalAdSales,
                    'total_acos' => $totalAcos,
                    'total_roas' => $totalRoas,
                    'total_sales' => $totalSales,
                    'all_performance_total' => [
                        'all_ad_spends_total' => round($allAdSpendsTotal, 2),
                        'all_ad_sales_total' => round($allAdSalesTotal, 2),
                        'all_ad_acos_total' => round($allAdAcosTotal, 2),
                        'all_ad_roas_total' => round($allAdRoasTotal, 2),
                        'all_sales_total' => round($allSalesTotal, 2),
                    ]
                ];

                $allAdvPrevData = ArrayHelper::merge($spPrevData, $sbPrevData, $sdPrevData, $stPrevData);
                $matchTypePrevDataArray = array_reduce($allAdvPrevData, function ($carry, $item) {
                    $matchType = isset($item['match_type']) ? $item['match_type'] : null;
                    // Initialize the match type if it doesn't exist in carry
                    if (!isset($carry[$matchType])) {
                        $carry[$matchType] = [
                            'sales' => 0,
                            'spend' => 0,
                            'ROAS' => 0,
                            'ACoS_percentage' => 0,
                        ];
                    }
                    // Add spend to the corresponding match type
                    $carry[$matchType]['spend'] += round($item['spend'], 2);
                    $carry[$matchType]['sales'] += round($item['sales'], 2);
                    $carry[$matchType]['ACoS_percentage'] += round($item['ACoS_percentage'], 2);
                    $carry[$matchType]['ROAS'] += round($item['ROAS'], 2);
                    return $carry;
                }, []);
                $totalPrevAdSpends = $totalPrevAdSales = $totalPrevAcos = $totalPrevRoas = $totalPrevSales = [];
                foreach ($matchTypePrevDataArray as $matchType => $mtd) {
                    $match_type = ucfirst(strtolower($matchType));
                    if (strtoupper($match_type) == "TARGETING_EXPRESSION") {
                        $match_type = "PAT";
                    } elseif (strtoupper($match_type) == "TARGETING_EXPRESSION_PREDEFINED") {
                        $match_type = "Auto";
                    }
                    $totalPrevAdSpends[$match_type] = round($mtd['spend'], 2);
                    $totalPrevAdSales[$match_type] = round($mtd['sales'], 2);
                    $totalPrevAcos[$match_type] = round($mtd['ACoS_percentage'], 2);
                    $totalPrevRoas[$match_type] = round($mtd['ROAS'], 2);
                    $totalPrevSales[$match_type] = round($mtd['sales'], 2); // TODO: update with organic sales
                }
                $allPrevAdSpendsTotal = array_sum($totalPrevAdSpends);
                $allPrevAdSalesTotal = array_sum($totalPrevAdSales);
                $allPrevAdAcosTotal = ($allPrevAdSalesTotal) ? round(($allPrevAdSpendsTotal / $allPrevAdSalesTotal) * 100, 2) : 0;
                $allPrevAdRoasTotal = ($allPrevAdSpendsTotal) ? round(($allPrevAdSalesTotal / $allPrevAdSpendsTotal), 2) : 0;
                $allPrevSalesTotal = array_sum($totalPrevSales);

                $allPrevAdsPerformanceData = [
                    'total_ad_spends' => $totalPrevAdSpends,
                    'total_ad_sales' => $totalPrevAdSales,
                    'total_acos' => $totalPrevAcos,
                    'total_roas' => $totalPrevRoas,
                    'total_sales' => $totalPrevSales,
                    'all_performance_total' => [
                        'all_ad_spends_total' => round($allPrevAdSpendsTotal, 2),
                        'all_ad_sales_total' => round($allPrevAdSalesTotal, 2),
                        'all_ad_acos_total' => round($allPrevAdAcosTotal, 2),
                        'all_ad_roas_total' => round($allPrevAdRoasTotal, 2),
                        'all_sales_total' => round($allPrevSalesTotal, 2),
                    ]
                ];

                return [
                    'all_ads_performance_data' => $allAdsPerformanceData,
                    'all_ads_performance_graph_data' => $allGraphData,
                    'all_prev_ads_performance_data' => $allPrevAdsPerformanceData,
                    'all_prev_ads_performance_graph_data' => $allGraphPrevData
                ];
            }
            return false;
        } catch (\Exception $e) {
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            if ($loggedUser) {
                $this->logHelperObj->userSystemLog($loggedUser, 'Get Dashboard Advertising All Data', "Error", $e->getCode(), $e);
            } else {
                $this->logHelperObj->adminSystemLog(null, 'Get Dashboard Advertising All Data', "Error", $e->getCode(), $e);
            }
            return false;
        }
    }

    /**
     * get targeting data
     * @return array[]|false
     * @throws \yii\db\Exception
     */
    public function getAdvertisingAllTargetingData()
    {
        try {
            $startDate = $this->start_date;
            $endDate = $this->end_date;
            $marketplaceId = $this->marketplace_id;
            $prevEndDate = ($startDate) ? date('Y-m-d', strtotime('-1 day', strtotime($startDate))) : null;
            $daysDiffCount = DateHelper::getDaysCount($startDate, $endDate);
            $prevStartDate = ($prevEndDate) ? date('Y-m-d', strtotime('-' . $daysDiffCount . ' day', strtotime($prevEndDate))) : null;
            $matchType = $this->match_type;
            $matchType = ($matchType) ? explode(",", $matchType) : null;
            $advertisingType = $this->advertising_type;
            $metrics = $this->metrics;
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            $loggedUserDb = ($loggedUser) ? $loggedUser['db_name'] : null;
            if ($loggedUserDb) {
                SpTargetingReport::setDb($loggedUserDb);
                $advertisingDataQ = SpTargetingReport::find()
                    ->select([
                        'report_date',
                        'match_type',
                        'COUNT(DISTINCT targeting) AS targeting_count',
                        'ad_keyword_status'
                    ]);
                $advertisingDataQ->andFilterWhere(['match_type' => $matchType]);
                $advertisingDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                $advertisingDataPreQ = clone $advertisingDataQ;
                $advertisingDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                $advertisingDataPreQ->andFilterWhere(['BETWEEN', 'report_date', $prevStartDate, $prevEndDate]);
                $adTargetingData = $advertisingDataQ->groupBy(['match_type', 'ad_keyword_status'])->asArray()->all();
                $adTargetingPrevData = $advertisingDataPreQ->groupBy(['match_type', 'ad_keyword_status'])->asArray()->all();
                $currentCountData = $prevCountData = $targetingData = [];

                foreach ($adTargetingData as $targeting) { // Current Data
                    if (in_array($targeting['match_type'], ["PHRASE", "EXACT", "BROAD"])) {
                        $currentCountData["Keyword"][$targeting['ad_keyword_status']][] = $targeting;
                    } elseif ($targeting['match_type'] == "TARGETING_EXPRESSION") {
                        $currentCountData["PAT"][$targeting['ad_keyword_status']][] = $targeting;
                    } elseif ($targeting['match_type'] == "TARGETING_EXPRESSION_PREDEFINED") {
                        $currentCountData["Auto"][$targeting['ad_keyword_status']][] = $targeting;
                    }
                }
                foreach ($adTargetingPrevData as $targeting) { // Previous Data
                    if (in_array($targeting['match_type'], ["PHRASE", "EXACT", "BROAD"])) {
                        $prevCountData["Keyword"][$targeting['ad_keyword_status']][] = $targeting;
                    } elseif ($targeting['match_type'] == "TARGETING_EXPRESSION") {
                        $prevCountData["PAT"][$targeting['ad_keyword_status']][] = $targeting;
                    } elseif ($targeting['match_type'] == "TARGETING_EXPRESSION_PREDEFINED") {
                        $prevCountData["Auto"][$targeting['ad_keyword_status']][] = $targeting;
                    }
                }
                $matchTypeDataArray = array_keys($currentCountData);
                foreach ($matchTypeDataArray as $matchType) {
                    $currentActiveCount = (isset($currentCountData[$matchType]['ENABLED']) && !empty($currentCountData[$matchType]['ENABLED'])) ? array_sum(array_column($currentCountData[$matchType]['ENABLED'], 'targeting_count')) : 0;
                    $currentInactiveCount = (isset($currentCountData[$matchType]['PAUSED']) && !empty($currentCountData[$matchType]['PAUSED'])) ? array_sum(array_column($currentCountData[$matchType]['PAUSED'], 'targeting_count')) : 0;
                    $prevActiveCount = (isset($prevCountData[$matchType]['ENABLED']) && !empty($prevCountData[$matchType]['ENABLED'])) ? array_sum(array_column($prevCountData[$matchType]['ENABLED'], 'targeting_count')) : 0;
                    $prevInactiveCount = (isset($prevCountData[$matchType]['PAUSED']) && !empty($prevCountData[$matchType]['PAUSED'])) ? array_sum(array_column($prevCountData[$matchType]['PAUSED'], 'targeting_count')) : 0;
                    $activeChange = ($prevActiveCount) ? round((($currentActiveCount - $prevActiveCount) / $prevActiveCount) * 100, 2) : 0;
                    $inactiveChange = ($prevInactiveCount) ? round((($currentInactiveCount - $prevInactiveCount) / $prevInactiveCount) * 100, 2) : 0;
                    $targetingData[$matchType]['Active'] = [
                        'label' => "Active {$matchType}",
                        'current' => $currentActiveCount,
                        'prev' => $prevActiveCount,
                        'change_percentage' => $activeChange
                    ];
                    $targetingData[$matchType]['InActive'] = [
                        'label' => "Inactive {$matchType}",
                        'current' => $currentInactiveCount,
                        'prev' => $prevInactiveCount,
                        'change_percentage' => $inactiveChange
                    ];
                }
                return ['targeting_data' => $targetingData];
            }
            return false;
        } catch (\Exception $e) {
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            if ($loggedUser) {
                $this->logHelperObj->userSystemLog($loggedUser, 'Get Dashboard Advertising Targeting Data', "Error", $e->getCode(), $e);
            } else {
                $this->logHelperObj->adminSystemLog(null, 'Get Dashboard Advertising Targeting Data', "Error", $e->getCode(), $e);
            }
            return false;
        }
    }

    /**
     * get match type list for filter dropdown
     * @return string[]
     */
    public function getMatchTypeFilterDropDownList()
    {
        return [
            'EXACT' => 'Exact',
            'PHRASE' => 'Phrase',
            'BROAD' => 'Broad',
            'TARGETING_EXPRESSION_PREDEFINED' => 'Auto',
            'TARGETING_EXPRESSION' => 'PAT'
        ];
    }

    /**
     * get advertising type list for filter dropdown
     * @return string[]
     */
    public function getAdvertisingTypeDropDownList()
    {
        return [
            'SP' => 'Sponsored Products',
            'SB' => 'Sponsored Brands',
            //'SBV' => 'Sponsored Brand Video',
            'SD' => 'Sponsored Display',
            'ST' => 'Sponsored Television'
        ];
    }

    /**
     * get metrics list for filter dropdown
     * @return string[]
     */
    public function getMetricsDropDownList()
    {
        return [
            'acos' => 'ACoS',
            'roas' => 'RoAS',
            'spend' => 'Spend',
            'sales' => 'Total Sales',
            'cpc' => 'CPC',
            'cvr' => 'CVR',
            'unit_ordered' => 'Orders',
            'clicks' => 'Clicks',
            //'impressions' => 'Impressions',
            'ctr' => 'CTR',
            'spc' => 'SPC',
            //'ad_sales_percentage' => 'Ad Sales Percentage',
            //'total_sales' => 'Total Sales',
            //'total_orders' => 'Total Orders',
            //'tacos' => 'TACoS',
        ];
    }

    /**
     * get profile id list
     * @return array
     */
    public function getProfileIdList()
    {
        UserCredentials::setDb(\Yii::$app->params['loggedUserData']['user']['db_name']);
        $userCredentials = UserCredentials::find()->andFilterWhere(['credential_type' => UserCredentials::ADVERTISING_API_TYPE])
            ->andWhere(['status' => 1])->asArray()->all();
        $credentialDetails = [];
        foreach ($userCredentials as $us) {
            $credentialData = !empty($us['credential_details']) ? Json::decode($us['credential_details']) : null;
            $credentialDetails[$us['marketplace']][] = [
                'seller_name' => !empty($credentialData['seller_name']) ? $credentialData['seller_name'] : null,
                'profile_id' => !empty($credentialData['profile_id']) ? $credentialData['profile_id'] : null,
                'marketplace' => $us['marketplace'],
                'marketplace_id' => $us['marketplace_id'],
            ];
        }
        return $credentialDetails;
    }

    /**
     * get top search data
     * @return array[]|false
     * @throws \yii\db\Exception
     */
    public function getTopSearchTerm()
    {
        try {
            $startDate = $this->start_date;
            $endDate = $this->end_date;
            $marketplaceId = $this->marketplace_id;
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            $loggedUserDb = ($loggedUser) ? $loggedUser['db_name'] : null;
            if ($loggedUserDb) {
                SpSearchTermReport::setDb($loggedUserDb);
                $advertisingDataQ = SpSearchTermReport::find()
                    ->select([
                        'search_term',
                        'keyword',
                        'IFNULL(SUM(impressions), 0) AS impressions',
                        'IFNULL(SUM(clicks), 0) AS clicks',
                        'IFNULL(SUM(purchases7d), 0) AS unit_ordered',
                        'ROUND(IFNULL(SUM(sales7d), 0), 2) AS sales',
                        'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                        'ROUND(IFNULL((SUM(cost)/SUM(purchases7d)), 0), 2) AS CPO',
                        'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS CPC',
                        'ROUND(IFNULL((SUM(sales7d)/SUM(cost)), 0), 2) AS ROAS',
                        'ROUND(IFNULL((SUM(cost)/SUM(sales7d)), 0), 2) AS ACoS',
                        'ROUND(IFNULL((SUM(cost)/SUM(sales7d))*100, 0), 2) AS ACoS_percentage',
                        'ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) AS CTR',
                    ]);
                $advertisingDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                $advertisingDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                $adData = $advertisingDataQ->groupBy(['search_term'])
                    ->orderBy(['SUM(IFNULL(sales14d, 0))' => SORT_DESC])
                    ->limit(10)->asArray()->all();
                return $adData;
            }
            return false;
        } catch (\Exception $e) {
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            if ($loggedUser) {
                $this->logHelperObj->userSystemLog($loggedUser, 'Get Dashboard Advertising Top Search Term Data', "Error", $e->getCode(), $e);
            } else {
                $this->logHelperObj->adminSystemLog(null, 'Get Dashboard Advertising Top Search Term', "Error", $e->getCode(), $e);
            }
            return false;
        }
    }

    /**
     * get active keywords data
     * @return array[]|false
     * @throws \yii\db\Exception
     */
    public function getActiveKeywords()
    {
        try {
            $startDate = $this->start_date;
            $endDate = $this->end_date;
            $marketplaceId = $this->marketplace_id;
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            $loggedUserDb = ($loggedUser) ? $loggedUser['db_name'] : null;
            if ($loggedUserDb) {
                SpTargetingReport::setDb($loggedUserDb);
                $advertisingDataQ = SpTargetingReport::find()
                    ->select([
                        'keyword_id',
                        'keyword',
                        'keyword_type',
                        'match_type',
                        'targeting',
                        'ad_keyword_status',
                        'IFNULL(SUM(impressions), 0) AS impressions',
                        'IFNULL(SUM(clicks), 0) AS clicks',
                        'IFNULL(SUM(purchases7d), 0) AS unit_ordered',
                        'ROUND(IFNULL(SUM(sales7d), 0), 2) AS sales',
                        'ROUND(IFNULL(SUM(cost), 0), 2) AS spend',
                        'ROUND(IFNULL((SUM(cost)/SUM(purchases7d)), 0), 2) AS CPO',
                        'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS CPC',
                        'ROUND(IFNULL((SUM(sales7d)/SUM(cost)), 0), 2) AS ROAS',
                        'ROUND(IFNULL((SUM(cost)/SUM(sales7d)), 0), 2) AS ACoS',
                        'ROUND(IFNULL((SUM(cost)/SUM(sales7d))*100, 0), 2) AS ACoS_percentage',
                        'ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) AS CTR',
                        'ROUND(IFNULL((SUM(purchases7d)/SUM(clicks))*100, 0), 2) AS CVR', // conversion_rate
                    ]);
                $advertisingDataQ->andFilterWhere(['BETWEEN', 'report_date', $startDate, $endDate]);
                $advertisingDataQ->andFilterWhere(['marketplace_id' => $marketplaceId]);
                $advertisingDataQ->andFilterWhere(['ad_keyword_status' => 'ENABLED']);
                $adData = $advertisingDataQ->groupBy(['keyword'])
                    ->asArray()->all();
                return $adData;
            }
            return false;
        } catch (\Exception $e) {
            $loggedUser = \Yii::$app->params['loggedUserData']['user'];
            if ($loggedUser) {
                $this->logHelperObj->userSystemLog($loggedUser, 'Get Active Keywords Data', "Error", $e->getCode(), $e);
            } else {
                $this->logHelperObj->adminSystemLog(null, 'Get Active Keywords Data', "Error", $e->getCode(), $e);
            }
            return false;
        }
    }
}
