<?php

namespace app\modules\advertising\models;

use app\components\DbHelper;
use app\components\LogHelper;
use Yii;
use yii\base\Model;
use yii\helpers\ArrayHelper;
use yii\helpers\Json;

/**
 * Class keyword targeting
 * @package app\modules\advertising\models
 * @author <GAMITG>
 */
class KeywordTargetingFilter extends Model
{
    public $start_date, $end_date, $search, $campaign_type, $targeting_type, $campaign_state,
        $match_type, $keyword_state, $metric_filter, $portfolio_id,
        $logHelperObj, $marketplace_id, $dbHelperObj, $is_negative;

    public function __construct($config = [])
    {
        $this->logHelperObj = (new LogHelper());
        $this->dbHelperObj = (new DbHelper());
        parent::__construct($config);
    }

    public function rules()
    {
        return [
            [['start_date', 'end_date', 'search', 'campaign_type', 'targeting_type', 'campaign_state', 'match_type', 'keyword_state', 'portfolio_id', 'metric_filter', 'marketplace_id', 'is_negative'], 'safe'],
        ];
    }

    // public function getKeywordSearchTermData($loggedUser = null)
    // {
    //     try {
    //         $spSearchTermData = $spCampaignData = $data = [];
    //         $where = $having = "";
    //         if (!empty($this->metric_filter)) {
    //             foreach ($this->metric_filter as $index => $filterColumn) {
    //                 if (!empty($filterColumn['attribute']) && !empty($filterColumn['operator'])) {
    //                     $value = isset($filterColumn['value']) ? $filterColumn['value'] : 0;
    //                     if ($index == 0) {
    //                         $having .= " having ";
    //                     }
    //                     if ($index != 0) {
    //                         $having .= " AND ";
    //                     }
    //                     if (in_array($filterColumn['attribute'], ['clicks', 'impressions', 'cost', 'sales14d', 'sales1d', 'sales7d', 'sales30d'])) {
    //                         $having .= " ROUND(SUM(sp_search_term_report.{$filterColumn['attribute']}), 2) {$filterColumn['operator']} {$value} ";
    //                     }
    //                     if ($filterColumn['attribute'] == 'RoAS') {
    //                         $having .= " ROUND(IFNULL((SUM(sp_search_term_report.sales7d)/SUM(sp_search_term_report.cost)), 0), 2) {$filterColumn['operator']} {$value} ";
    //                     }
    //                     if ($filterColumn['attribute'] == 'RoAS_per') {
    //                         $having .= " ROUND(IFNULL((SUM(sp_search_term_report.sales7d)/SUM(sp_search_term_report.cost))*100, 0), 2) {$filterColumn['operator']} {$value} ";
    //                     }
    //                     if ($filterColumn['attribute'] == 'ACoS') {
    //                         $having .= " ROUND(IFNULL((SUM(sp_search_term_report.cost)/SUM(sp_search_term_report.sales7d)), 0), 2) {$filterColumn['operator']} {$value} ";
    //                     }
    //                     if ($filterColumn['attribute'] == 'SPC') {
    //                         $having .= " ROUND(IFNULL((SUM(sp_search_term_report.sales7d)/SUM(sp_search_term_report.clicks)), 0), 2) {$filterColumn['operator']} {$value} ";
    //                     }
    //                     if ($filterColumn['attribute'] == 'CPC') {
    //                         $having .= " ROUND(IFNULL((SUM(sp_search_term_report.cost)/SUM(sp_search_term_report.clicks)), 0), 2) {$filterColumn['operator']} {$value} ";
    //                     }
    //                     if ($filterColumn['attribute'] == 'CPM') {
    //                         $having .= " ROUND(IFNULL((SUM(sp_search_term_report.cost)/SUM(sp_search_term_report.impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
    //                     }
    //                     if ($filterColumn['attribute'] == 'SPM') {
    //                         $having .= " ROUND(IFNULL((SUM(sp_search_term_report.cost)/SUM(sp_search_term_report.impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
    //                     }
    //                     if ($filterColumn['attribute'] == 'CTR') {
    //                         $having .= " ROUND(IFNULL((SUM(sp_search_term_report.clicks)/SUM(sp_search_term_report.impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
    //                     }
    //                 }
    //             }
    //         }
    //         if (!empty($this->portfolio_id)) {
    //             $where .= " AND all_campaign_list.portfolio_id = '{$this->portfolio_id}' ";
    //         }
    //         if (!empty($this->campaign_type)) {
    //             if (is_array($this->campaign_type)) {
    //                 $types = array_map(function ($type) {
    //                     return "'" . addslashes($type) . "'";
    //                 }, $this->campaign_type);
    //                 $where .= " AND all_campaign_list.ad_type IN (" . implode(',', $types) . ") ";
    //             } else {
    //                 $type = addslashes($this->campaign_type);
    //                 $where .= " AND all_campaign_list.ad_type = '" . $type . "' ";
    //             }
    //         }
    //         if (!empty($this->targeting_type)) {
    //             $where .= " AND all_campaign_list.targeting_settings = '{$this->targeting_type}' ";
    //         }
    //         if (!empty($this->start_date) && !empty($this->end_date)) {
    //             $where .= " AND sp_search_term_report.report_date >= '{$this->start_date}'
    //                 AND sp_search_term_report.report_date <= '{$this->end_date}' ";
    //         }
    //         if (!empty($this->search)) {
    //             $where .= " AND ( sp_search_term_report.search_term LIKE '%{$this->search}%' OR 
    //                  sp_search_term_report.campaign_name LIKE '%{$this->search}%' OR 
    //                  sp_search_term_report.ad_group_name LIKE '%{$this->search}%' ) ";
    //         }
    //         if (!empty($this->campaign_state)) {
    //             $where .= " AND sp_search_term_report.campaign_status = '{$this->campaign_state}' ";
    //         }
    //         if (!empty($this->match_type)) {
    //             $where .= " AND sp_search_term_report.match_type = '{$this->match_type}' ";
    //         }
    //         if (!empty($this->keyword_state)) {
    //             $where .= " AND sp_search_term_report.ad_keyword_status = '{$this->keyword_state}' ";
    //         }
    //         if (!empty($this->is_negative)) {
    //             $where .= " AND sp_search_term_report.sales7d = 0";
    //         } else {
    //             $where .= " AND sp_search_term_report.sales7d  > 0";
    //         }
    //         $dbConnection = $this->dbHelperObj->getUserDBConnection($loggedUser);
    //         $dbConnection->open();
    //         $keywordSqlQuery = "SELECT 
    //                 sp_search_term_report.id, sp_search_term_report.report_date, 
    //                 sp_search_term_report.campaign_name, sp_search_term_report.campaign_id,
    //                 sp_search_term_report.portfolio_id, 
    //                 sp_search_term_report.search_term, sp_search_term_report.ad_group_name, 
    //                 sp_search_term_report.match_type, sp_search_term_report.campaign_id,
    //                 sp_search_term_report.ad_keyword_status,
    //                 all_campaign_list.targeting_settings as targeting_type, all_campaign_list.ad_type,
    //                 ROUND(SUM(sp_search_term_report.clicks), 2) as clicks, 
    //                 ROUND(SUM(sp_search_term_report.impressions), 2) as impressions,
    //                 ROUND(SUM(sp_search_term_report.cost), 2) as cost,
    //                 ROUND(IFNULL((SUM(sp_search_term_report.sales7d)/SUM(sp_search_term_report.cost)), 0), 2) as RoAS,
    //                 ROUND(IFNULL((SUM(sp_search_term_report.sales7d)/SUM(sp_search_term_report.cost))*100, 0), 2) AS RoAS_per,
    //                 ROUND(IFNULL((SUM(sp_search_term_report.cost)/SUM(sp_search_term_report.sales7d)), 0), 2) AS ACoS,
    //                 ROUND(IFNULL((SUM(sp_search_term_report.sales7d)/SUM(sp_search_term_report.clicks)), 0), 2) AS SPC,
    //                 ROUND(IFNULL((SUM(sp_search_term_report.cost)/SUM(sp_search_term_report.clicks)), 0), 2) AS CPC,
    //                 ROUND(IFNULL((SUM(sp_search_term_report.cost)/SUM(sp_search_term_report.impressions)), 0), 2) AS CPM,
    //                 ROUND(IFNULL((SUM(sp_search_term_report.cost)/SUM(sp_search_term_report.impressions)), 0), 2) AS SPM,
    //                 ROUND(IFNULL((SUM(sp_search_term_report.clicks)/SUM(sp_search_term_report.impressions)), 0), 2) AS CTR,
    //                 ROUND(SUM(sp_search_term_report.sales14d), 2) as sales14d,
    //                 SUM(sp_search_term_report.purchases14d) as purchases14d,
    //                 ROUND(SUM(sp_search_term_report.sales1d), 2) as sales1d,
    //                 SUM(sp_search_term_report.purchases1d) as purchases1d,
    //                 ROUND(SUM(sp_search_term_report.sales7d), 2) as sales7d,
    //                 SUM(sp_search_term_report.purchases7d) as purchases7d,
    //                 ROUND(SUM(sp_search_term_report.sales30d), 2) as sales30d,
    //                 SUM(sp_search_term_report.purchases30d) as purchases30d
    //                 FROM `sp_search_term_report` 
    //                 LEFT JOIN all_campaign_list ON all_campaign_list.campaign_id = sp_search_term_report.campaign_id
    //                 WHERE sp_search_term_report.marketplace_id = '{$this->marketplace_id}' 
    //                 " . $where . "
    //                 GROUP BY search_term " . $having . " ";
    //         $spSearchTermData = $dbConnection->createCommand($keywordSqlQuery)->queryAll();
    //         $dbConnection->close();
    //         $campaignIds = ArrayHelper::getColumn($spSearchTermData, 'campaign_id');
    //         $allCampaignList = AllCampaignList::find()
    //             ->select(['id', 'ad_type as campaign_type', 'campaign_id', 'campaign_name', 'targeting_settings as targeting_type'])
    //             ->andWhere(['IN', 'campaign_id', $campaignIds])->asArray()->all();
    //         if (!empty($spSearchTermData)) {
    //             foreach ($spSearchTermData as $spSearchTermDataItem) {
    //                 $spCampaignData[$spSearchTermDataItem['campaign_id']][] = $spSearchTermDataItem;
    //             }
    //         }
    //         foreach ($allCampaignList as $campaignItem) {
    //             $campaignItem['search_term_list'] = isset($spCampaignData[$campaignItem['campaign_id']]) ? $spCampaignData[$campaignItem['campaign_id']] : null;
    //             $data[] = $campaignItem;
    //         }
    //         return $data;
    //     } catch (\Exception $e) {
    //         print_r($e->getMessage());
    //         die;
    //         return [];
    //     }
    // }

    public function getKeywordSearchTermData($loggedUser = null)
    {
        try {
            $spSearchTermData = $spCampaignData = $sbSearchTermData = $sbCampaignData = $data = [];
            $spWhere = $spHaving = $sbWhere = $sbHaving = "";

            // If campaign_type is empty, get data from both types
            $campaignTypes = !empty($this->campaign_type) ? $this->campaign_type : ['SPONSORED_PRODUCTS', 'SPONSORED_BRANDS'];
            
            foreach ($campaignTypes as $type) {
                switch ($type) {
                    case 'SPONSORED_PRODUCTS':
                            if (!empty($this->metric_filter)) {
                                foreach ($this->metric_filter as $index => $filterColumn) {
                                    if (!empty($filterColumn['attribute']) && !empty($filterColumn['operator'])) {
                                        if ($filterColumn['operator'] == '==') {
                                            $filterColumn['operator'] = '=';
                                        }
                                        $value = isset($filterColumn['value']) ? $filterColumn['value'] : 0;
                                        // Handle exact equality for floating point values
                                        if ($filterColumn['operator'] == '=') {
                                            $filterColumn['operator'] = 'BETWEEN';
                                            $tolerance = 0.01; // Small tolerance for floating point comparison
                                            $value = ($value - $tolerance) . ' AND ' . ($value + $tolerance);
                                        }
                                        if ($index == 0) {
                                            $spHaving .= " having ";
                                        }
                                        if ($index != 0) {
                                            $spHaving .= " AND ";
                                        }
                                        if (in_array($filterColumn['attribute'], ['clicks', 'impressions', 'cost', 'sales','spend', 'sales30d','unit_ordered'])) {
                                            if($filterColumn['attribute'] == 'sales') {
                                                $filterColumn['attribute'] = 'sales7d';
                                            }
                                            if($filterColumn['attribute'] == 'unit_ordered') {
                                                $filterColumn['attribute'] = 'purchases7d';
                                            }
                                            if($filterColumn['attribute'] == 'spend') {
                                                $filterColumn['attribute'] = 'cost';
                                            }
                                            if ($filterColumn['operator'] == 'BETWEEN') {
                                                $spHaving .= " ROUND(SUM(sp_search_term_report.{$filterColumn['attribute']}), 2) BETWEEN {$value} ";
                                            } else {
                                                $spHaving .= " ROUND(SUM(sp_search_term_report.{$filterColumn['attribute']}), 2) {$filterColumn['operator']} {$value} ";
                                            }
                                        }
                                        if ($filterColumn['attribute'] == 'RoAS') {
                                            if ($filterColumn['operator'] == 'BETWEEN') {
                                                $spHaving .= " ROUND(IFNULL((SUM(sp_search_term_report.sales7d)/SUM(sp_search_term_report.cost)), 0), 2) BETWEEN {$value} ";
                                            } else {
                                                $spHaving .= " ROUND(IFNULL((SUM(sp_search_term_report.sales7d)/SUM(sp_search_term_report.cost)), 0), 2) {$filterColumn['operator']} {$value} ";
                                            }
                                        }
                                        if ($filterColumn['attribute'] == 'RoAS_per') {
                                            if ($filterColumn['operator'] == 'BETWEEN') {
                                                $spHaving .= " ROUND(IFNULL((SUM(sp_search_term_report.sales7d)/SUM(sp_search_term_report.cost))*100, 0), 2) BETWEEN {$value} ";
                                            } else {
                                                $spHaving .= " ROUND(IFNULL((SUM(sp_search_term_report.sales7d)/SUM(sp_search_term_report.cost))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                                            }
                                        }
                                        if ($filterColumn['attribute'] == 'ACoS') {
                                            if ($filterColumn['operator'] == 'BETWEEN') {
                                                $spHaving .= " ROUND(IFNULL((SUM(sp_search_term_report.cost)/SUM(sp_search_term_report.sales7d)), 0), 2) BETWEEN {$value} ";
                                            } else {
                                                $spHaving .= " ROUND(IFNULL((SUM(sp_search_term_report.cost)/SUM(sp_search_term_report.sales7d)), 0), 2) {$filterColumn['operator']} {$value} ";
                                            }
                                        }
                                        if ($filterColumn['attribute'] == 'SPC') {
                                            if ($filterColumn['operator'] == 'BETWEEN') {
                                                $spHaving .= " ROUND(IFNULL((SUM(sp_search_term_report.sales7d)/SUM(sp_search_term_report.clicks)), 0), 2) BETWEEN {$value} ";
                                            } else {
                                                $spHaving .= " ROUND(IFNULL((SUM(sp_search_term_report.sales7d)/SUM(sp_search_term_report.clicks)), 0), 2) {$filterColumn['operator']} {$value} ";
                                            }
                                        }
                                        if ($filterColumn['attribute'] == 'CPC') {
                                            if ($filterColumn['operator'] == 'BETWEEN') {
                                                $spHaving .= " ROUND(IFNULL((SUM(sp_search_term_report.cost)/SUM(sp_search_term_report.clicks)), 0), 2) BETWEEN {$value} ";
                                            } else {
                                                $spHaving .= " ROUND(IFNULL((SUM(sp_search_term_report.cost)/SUM(sp_search_term_report.clicks)), 0), 2) {$filterColumn['operator']} {$value} ";
                                            }
                                        }
                                        if ($filterColumn['attribute'] == 'CPM') {
                                            if ($filterColumn['operator'] == 'BETWEEN') {
                                                $spHaving .= " ROUND(IFNULL((SUM(sp_search_term_report.cost)/SUM(sp_search_term_report.impressions)), 0), 2) BETWEEN {$value} ";
                                            } else {
                                                $spHaving .= " ROUND(IFNULL((SUM(sp_search_term_report.cost)/SUM(sp_search_term_report.impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                                            }
                                        }
                                        if ($filterColumn['attribute'] == 'SPM') {
                                            if ($filterColumn['operator'] == 'BETWEEN') {
                                                $spHaving .= " ROUND(IFNULL((SUM(sp_search_term_report.cost)/SUM(sp_search_term_report.impressions)), 0), 2) BETWEEN {$value} ";
                                            } else {
                                                $spHaving .= " ROUND(IFNULL((SUM(sp_search_term_report.cost)/SUM(sp_search_term_report.impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                                            }
                                        }
                                        if ($filterColumn['attribute'] == 'CTR') {
                                            if ($filterColumn['operator'] == 'BETWEEN') {
                                                $spHaving .= " ROUND(IFNULL((SUM(sp_search_term_report.clicks)/SUM(sp_search_term_report.impressions)), 0), 2) BETWEEN {$value} ";
                                            } else {
                                                $spHaving .= " ROUND(IFNULL((SUM(sp_search_term_report.clicks)/SUM(sp_search_term_report.impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                                            }
                                        }
                                    }
                                }
                            }
                            if (!empty($this->portfolio_id)) {
                                $spWhere .= " AND all_campaign_list.portfolio_id = '{$this->portfolio_id}' ";
                            }
                            // Always filter by SPONSORED_PRODUCTS for this case
                            $spWhere .= " AND all_campaign_list.ad_type = 'SPONSORED_PRODUCTS' ";
                            if (!empty($this->targeting_type)) {
                                $spWhere .= " AND all_campaign_list.targeting_settings = '{$this->targeting_type}' ";
                            }
                            if (!empty($this->start_date) && !empty($this->end_date)) {
                                $spWhere .= " AND sp_search_term_report.report_date >= '{$this->start_date}'
                                    AND sp_search_term_report.report_date <= '{$this->end_date}' ";
                            }
                            if (!empty($this->search)) {
                                $spWhere .= " AND ( sp_search_term_report.search_term LIKE '%{$this->search}%' OR 
                                     sp_search_term_report.campaign_name LIKE '%{$this->search}%' OR 
                                     sp_search_term_report.ad_group_name LIKE '%{$this->search}%' ) ";
                            }
                            if (!empty($this->campaign_state)) {
                                $spWhere .= " AND all_campaign_list.state = '{$this->campaign_state}' ";
                            }
                            if (!empty($this->match_type)) {
                                $spWhere .= " AND sp_search_term_report.match_type = '{$this->match_type}' ";
                            }
                            if (!empty($this->keyword_state)) {
                                $spWhere .= " AND sp_search_term_report.ad_keyword_status = '{$this->keyword_state}' ";
                            }
                            if (empty($this->metric_filter)) {
                                if (!empty($this->is_negative)) {
                                    $spWhere .= " AND sp_search_term_report.sales7d = 0";
                                } else {
                                    $spWhere .= " AND sp_search_term_report.sales7d  > 0";
                                }
                            }
                            $dbConnection = $this->dbHelperObj->getUserDBConnection($loggedUser);
                            $dbConnection->open();
                            $keywordSqlQuery = "SELECT 
                                    sp_search_term_report.id, sp_search_term_report.report_date, 
                                    sp_search_term_report.campaign_name, sp_search_term_report.campaign_id,
                                    sp_search_term_report.portfolio_id, 
                                    sp_search_term_report.search_term, sp_search_term_report.ad_group_name, 
                                    sp_search_term_report.match_type, sp_search_term_report.campaign_id,
                                    sp_search_term_report.ad_keyword_status,
                                    all_campaign_list.targeting_settings as targeting_type, all_campaign_list.ad_type,
                                    ROUND(SUM(sp_search_term_report.clicks), 2) as clicks, 
                                    ROUND(SUM(sp_search_term_report.impressions), 2) as impressions,
                                    ROUND(SUM(sp_search_term_report.cost), 2) as cost,
                                    ROUND(IFNULL((SUM(sp_search_term_report.sales7d)/SUM(sp_search_term_report.cost)), 0), 2) as RoAS,
                                    ROUND(IFNULL((SUM(sp_search_term_report.sales7d)/SUM(sp_search_term_report.cost))*100, 0), 2) AS RoAS_per,
                                    ROUND(IFNULL((SUM(sp_search_term_report.cost)/SUM(sp_search_term_report.sales7d)), 0), 2) AS ACoS,
                                    ROUND(IFNULL((SUM(sp_search_term_report.sales7d)/SUM(sp_search_term_report.clicks)), 0), 2) AS SPC,
                                    ROUND(IFNULL((SUM(sp_search_term_report.cost)/SUM(sp_search_term_report.clicks)), 0), 2) AS CPC,
                                    ROUND(IFNULL((SUM(sp_search_term_report.cost)/SUM(sp_search_term_report.impressions)), 0), 2) AS CPM,
                                    ROUND(IFNULL((SUM(sp_search_term_report.cost)/SUM(sp_search_term_report.impressions)), 0), 2) AS SPM,
                                    ROUND(IFNULL((SUM(sp_search_term_report.clicks)/SUM(sp_search_term_report.impressions)), 0), 2) AS CTR,
                                    ROUND(SUM(sp_search_term_report.sales14d), 2) as sales14d,
                                    SUM(sp_search_term_report.purchases14d) as purchases14d,
                                    ROUND(SUM(sp_search_term_report.sales1d), 2) as sales1d,
                                    SUM(sp_search_term_report.purchases1d) as purchases1d,
                                    ROUND(SUM(sp_search_term_report.sales7d), 2) as sales7d,
                                    SUM(sp_search_term_report.purchases7d) as purchases7d,
                                    ROUND(SUM(sp_search_term_report.sales30d), 2) as sales30d,
                                    SUM(sp_search_term_report.purchases30d) as purchases30d
                                    FROM `sp_search_term_report` 
                                    LEFT JOIN all_campaign_list ON all_campaign_list.campaign_id = sp_search_term_report.campaign_id
                                    WHERE sp_search_term_report.marketplace_id = '{$this->marketplace_id}' 
                                    " . $spWhere . "
                                    GROUP BY search_term " . $spHaving . " ";
                            $spSearchTermData = $dbConnection->createCommand($keywordSqlQuery)->queryAll();
                            $dbConnection->close();
                            $campaignIds = ArrayHelper::getColumn($spSearchTermData, 'campaign_id');
                            $allCampaignList = AllCampaignList::find()
                                ->select(['id', 'ad_type as campaign_type', 'campaign_id', 'campaign_name', 'targeting_settings as targeting_type'])
                                ->andWhere(['IN', 'campaign_id', $campaignIds])->asArray()->all();
                            if (!empty($spSearchTermData)) {
                                foreach ($spSearchTermData as $spSearchTermDataItem) {
                                    $spCampaignData[$spSearchTermDataItem['campaign_id']][] = $spSearchTermDataItem;
                                }
                            }
                            foreach ($allCampaignList as $campaignItem) {
                                $campaignItem['search_term_list'] = isset($spCampaignData[$campaignItem['campaign_id']]) ? $spCampaignData[$campaignItem['campaign_id']] : null;
                                $data[] = $campaignItem;
                            }
                            break;

                        case 'SPONSORED_BRANDS':
                          
                            if (!empty($this->metric_filter)) {
                                foreach ($this->metric_filter as $index => $filterColumn) {
                                    if (!empty($filterColumn['attribute']) && !empty($filterColumn['operator'])) {
                                        if ($filterColumn['operator'] == '==') {
                                            $filterColumn['operator'] = '=';
                                        }
                                        $value = isset($filterColumn['value']) ? $filterColumn['value'] : 0;
                                        // Handle exact equality for floating point values
                                        if ($filterColumn['operator'] == '=') {
                                            $filterColumn['operator'] = 'BETWEEN';
                                            $tolerance = 0.01; // Small tolerance for floating point comparison
                                            $value = ($value - $tolerance) . ' AND ' . ($value + $tolerance);
                                        }
                                        if ($index == 0) {
                                            $sbHaving .= " having ";
                                        }
                                        if ($index != 0) {
                                            $sbHaving .= " AND ";
                                        }
                                        if (in_array($filterColumn['attribute'], ['clicks', 'impressions', 'cost', 'spend','sales14d', 'sales1d', 'sales7d', 'sales30d','sales','unit_ordered'])) {
                                              if($filterColumn['attribute'] == 'unit_ordered') {
                                                $filterColumn['attribute'] = 'purchases';
                                            }
                                             if($filterColumn['attribute'] == 'spend') {
                                                $filterColumn['attribute'] = 'cost';
                                            }
                                            if ($filterColumn['operator'] == 'BETWEEN') {
                                                $sbHaving .= " ROUND(SUM({$filterColumn['attribute']}), 2) BETWEEN {$value} ";
                                            } else {
                                                $sbHaving .= " ROUND(SUM({$filterColumn['attribute']}), 2) {$filterColumn['operator']} {$value} ";
                                            }
                                        }
                                        if ($filterColumn['attribute'] == 'RoAS') {
                                            if ($filterColumn['operator'] == 'BETWEEN') {
                                                $sbHaving .= " ROUND(IFNULL((SUM(sales)/SUM(cost)), 0), 2) BETWEEN {$value} ";
                                            } else {
                                                $sbHaving .= " ROUND(IFNULL((SUM(sales)/SUM(cost)), 0), 2) {$filterColumn['operator']} {$value} ";
                                            }
                                        }
                                        if ($filterColumn['attribute'] == 'RoAS_per') {
                                            if ($filterColumn['operator'] == 'BETWEEN') {
                                                $sbHaving .= " ROUND(IFNULL((SUM(sales)/SUM(cost))*100, 0), 2) BETWEEN {$value} ";
                                            } else {
                                                $sbHaving .= " ROUND(IFNULL((SUM(sales)/SUM(cost))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                                            }
                                        }
                                        if ($filterColumn['attribute'] == 'ACoS') {
                                            if ($filterColumn['operator'] == 'BETWEEN') {
                                                $sbHaving .= " ROUND(IFNULL((SUM(cost)/SUM(sales)), 0), 2) BETWEEN {$value} ";
                                            } else {
                                                $sbHaving .= " ROUND(IFNULL((SUM(cost)/SUM(sales)), 0), 2) {$filterColumn['operator']} {$value} ";
                                            }
                                        }
                                        if ($filterColumn['attribute'] == 'SPC') {
                                            if ($filterColumn['operator'] == 'BETWEEN') {
                                                $sbHaving .= " ROUND(IFNULL((SUM(sales)/SUM(clicks)), 0), 2) BETWEEN {$value} ";
                                            } else {
                                                $sbHaving .= " ROUND(IFNULL((SUM(sales)/SUM(clicks)), 0), 2) {$filterColumn['operator']} {$value} ";
                                            }
                                        }
                                        if ($filterColumn['attribute'] == 'CPC') {
                                            if ($filterColumn['operator'] == 'BETWEEN') {
                                                $sbHaving .= " ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) BETWEEN {$value} ";
                                            } else {
                                                $sbHaving .= " ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) {$filterColumn['operator']} {$value} ";
                                            }
                                        }
                                        if ($filterColumn['attribute'] == 'CPM') {
                                            if ($filterColumn['operator'] == 'BETWEEN') {
                                                $sbHaving .= " ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) BETWEEN {$value} ";
                                            } else {
                                                $sbHaving .= " ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                                            }
                                        }
                                        if ($filterColumn['attribute'] == 'SPM') {
                                            if ($filterColumn['operator'] == 'BETWEEN') {
                                                $sbHaving .= " ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) BETWEEN {$value} ";
                                            } else {
                                                $sbHaving .= " ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                                            }
                                        }
                                        if ($filterColumn['attribute'] == 'CTR') {
                                            if ($filterColumn['operator'] == 'BETWEEN') {
                                                $sbHaving .= " ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) BETWEEN {$value} ";
                                            } else {
                                                $sbHaving .= " ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                                            }
                                        }
                                    }
                                }
                            }
                            if (!empty($this->targeting_type)) {
                                $sbWhere .= " AND all_campaign_list.targeting_settings = '{$this->targeting_type}' ";
                            }
                            if (!empty($this->start_date) && !empty($this->end_date)) {
                                $sbWhere .= " AND report_date >= '{$this->start_date}' AND report_date <= '{$this->end_date}' ";
                            }
                            if (!empty($this->search)) {
                                $sbWhere .= " AND ( search_term LIKE '%{$this->search}%' OR 
                                     campaign_name LIKE '%{$this->search}%' OR 
                                     ad_group_name LIKE '%{$this->search}%' ) ";
                            }
                            // if (!empty($this->campaign_state)) {
                            //     $sbWhere .= " AND sb_search_term_report_v2.campaign_status = '{$this->campaign_state}' ";
                            // }
                            if (!empty($this->campaign_state)) {
                                $sbWhere .= " AND all_campaign_list.state = '{$this->campaign_state}' ";
                            }
                            if (!empty($this->match_type)) {
                                $sbWhere .= " AND match_type = '{$this->match_type}' ";
                            }
                            if (!empty($this->keyword_state)) {
                                $sbWhere .= " AND ad_keyword_status = '{$this->keyword_state}' ";
                            }
                            if (empty($this->metric_filter)) {
                                if (!empty($this->is_negative)) {
                                    $sbWhere .= " AND sales = 0";
                                } else {
                                    $sbWhere .= " AND sales > 0";
                                }
                            }
                            $dbConnection = $this->dbHelperObj->getUserDBConnection($loggedUser);
                            $dbConnection->open();
                            $keywordSqlQuery = "SELECT 
                                    id, report_date, campaign_name, campaign_id,
                                    search_term, ad_group_name, match_type, ad_keyword_status,
                                    targeting_type, ad_type,
                                    ROUND(SUM(clicks), 2) as clicks, 
                                    ROUND(SUM(impressions), 2) as impressions,
                                    ROUND(SUM(cost), 2) as cost,
                                    ROUND(IFNULL((SUM(sales)/SUM(cost)), 0), 2) as RoAS,
                                    ROUND(IFNULL((SUM(sales)/SUM(cost))*100, 0), 2) AS RoAS_per,
                                    ROUND(IFNULL((SUM(cost)/SUM(sales)), 0), 2) AS ACoS,
                                    ROUND(IFNULL((SUM(sales)/SUM(clicks)), 0), 2) AS SPC,
                                    ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) AS CPC,
                                    ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) AS CPM,
                                    ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) AS SPM,
                                    ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) AS CTR,
                                    ROUND(SUM(sales), 2) as sales14d,
                                    SUM(purchases) as purchases14d,
                                    ROUND(SUM(sales), 2) as sales1d,
                                    SUM(purchases) as purchases1d,
                                    ROUND(SUM(sales), 2) as sales7d,
                                    SUM(purchases) as purchases7d,
                                    ROUND(SUM(sales), 2) as sales30d,
                                    SUM(purchases) as purchases30d
                                    FROM (
                                        SELECT 
                                            sb_search_term_report_v2.id, sb_search_term_report_v2.report_date, 
                                            sb_search_term_report_v2.campaign_name, sb_search_term_report_v2.campaign_id,
                                            sb_search_term_report_v2.search_term, sb_search_term_report_v2.ad_group_name, 
                                            sb_search_term_report_v2.match_type, sb_search_term_report_v2.ad_keyword_status,
                                            all_campaign_list.targeting_settings as targeting_type, all_campaign_list.ad_type,
                                            sb_search_term_report_v2.clicks, sb_search_term_report_v2.impressions, 
                                            sb_search_term_report_v2.cost, sb_search_term_report_v2.sales, sb_search_term_report_v2.purchases
                                        FROM `sb_search_term_report_v2` 
                                        LEFT JOIN all_campaign_list ON all_campaign_list.campaign_id = sb_search_term_report_v2.campaign_id
                                        WHERE sb_search_term_report_v2.marketplace_id = '{$this->marketplace_id}' 
                                        AND all_campaign_list.ad_type = 'SPONSORED_BRANDS'
                                        " . $sbWhere . "
                                        
                                        UNION ALL
                                        
                                        SELECT 
                                            sb_search_term_report.id, sb_search_term_report.report_date, 
                                            sb_search_term_report.campaign_name, sb_search_term_report.campaign_id,
                                            sb_search_term_report.search_term, sb_search_term_report.ad_group_name, 
                                            sb_search_term_report.match_type, sb_search_term_report.ad_keyword_status,
                                            all_campaign_list.targeting_settings as targeting_type, all_campaign_list.ad_type,
                                            sb_search_term_report.clicks, sb_search_term_report.impressions, 
                                            sb_search_term_report.cost, sb_search_term_report.sales, sb_search_term_report.purchases
                                        FROM `sb_search_term_report` 
                                        LEFT JOIN all_campaign_list ON all_campaign_list.campaign_id = sb_search_term_report.campaign_id
                                        WHERE sb_search_term_report.marketplace_id = '{$this->marketplace_id}' 
                                        " . $sbWhere . "
                                    ) combined_data
                                    GROUP BY search_term " . $sbHaving . " ";
                            $spSearchTermData = $dbConnection->createCommand($keywordSqlQuery)->queryAll();
                            $dbConnection->close();
                            $campaignIds = ArrayHelper::getColumn($spSearchTermData, 'campaign_id');
                            $allCampaignList = AllCampaignList::find()
                                ->select(['id', 'ad_type as campaign_type', 'campaign_id', 'campaign_name', 'targeting_settings as targeting_type'])
                                ->andWhere(['IN', 'campaign_id', $campaignIds])->asArray()->all();
                            if (!empty($spSearchTermData)) {
                                foreach ($spSearchTermData as $spSearchTermDataItem) {
                                    $spCampaignData[$spSearchTermDataItem['campaign_id']][] = $spSearchTermDataItem;
                                }
                            }
                            foreach ($allCampaignList as $campaignItem) {
                                $campaignItem['search_term_list'] = isset($spCampaignData[$campaignItem['campaign_id']]) ? $spCampaignData[$campaignItem['campaign_id']] : null;
                                $data[] = $campaignItem;
                            }
                            break;
                    }
                }
            return $data;
        } catch (\Exception $e) {
            print_r($e->getMessage());
            die;
            return [];
        }
    }
}
