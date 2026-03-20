<?php

namespace app\modules\targeting\models;

use yii\base\Model;
use yii\data\ActiveDataProvider;
use yii\helpers\Json;

/**
 * AllSearchTermListSearch represents the model behind the search form of `app\models\AllSearchTermList`.
 */
class AllSearchTermListSearch extends AllSearchTermList
{
    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['id', 'impressions', 'clicks', 'created_at', 'updated_at'], 'integer'],
            [['report_date', 'search_term', 'keyword', 'keyword_id', 'ad_keyword_status', 'keyword_type', 'match_type', 'portfolio_id', 'campaign_name', 'campaign_id', 'campaign_type', 'campaign_status', 'ad_group_name', 'ad_group_id', 'marketplace_id', 'marketplace', 'region', 'profile_id'], 'safe'],
            [['keyword_bid', 'cost', 'purchases1d', 'purchases7d', 'purchases14d', 'purchases30d', 'sales1d', 'sales7d', 'sales14d', 'sales30d'], 'number'],
            [['ACoS', 'RoAS', 'RoAS_per', 'SPC', 'CPC', 'CPM', 'SPM', 'CTR'], 'safe'],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function scenarios()
    {
        // bypass scenarios() implementation in the parent class
        return Model::scenarios();
    }

    /**
     * Creates data provider instance with search query applied
     *
     * @param array $params
     *
     * @return ActiveDataProvider
     */
    public function search($params)
    {
        $query = AllSearchTermList::find();

        // add conditions that should always apply here
        $query->select(['id', 'search_term', 'keyword', 'keyword_type', 'portfolio_id',
            'keyword_id', 'ad_keyword_status',
            'campaign_name', 'ad_group_name', 'IFNULL(SUM(clicks), 0) as clicks', 'IFNULL(SUM(cost), 0) as cost',
            'IFNULL(SUM(impressions), 0) as impressions', 'IFNULL(SUM(sales14d), 0) as sales14d',
            'portfolio_name', 'campaign_type', 'ad_group_name', 'targeting_type', 'campaign_id', 'ad_group_id', 'campaign_status']);

        $dataProvider = new ActiveDataProvider([
            'query' => $query,
        ]);

        $this->load($params);

        if (!$this->validate()) {
            // uncomment the following line if you do not want to return any records when validation fails
            // $query->where('0=1');
            return $dataProvider;
        }

        // grid filtering conditions
        $query->andFilterWhere([
            'id' => $this->id,
            'report_date' => $this->report_date,
            'keyword_bid' => $this->keyword_bid,
            'impressions' => $this->impressions,
            //'clicks' => $this->clicks,
            'cost' => $this->cost,
            'purchases1d' => $this->purchases1d,
            'purchases7d' => $this->purchases7d,
            'purchases14d' => $this->purchases14d,
            'purchases30d' => $this->purchases30d,
            'sales1d' => $this->sales1d,
            'sales7d' => $this->sales7d,
            'sales14d' => $this->sales14d,
            'sales30d' => $this->sales30d,
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
        ]);

        $query->andFilterWhere(['like', 'search_term', $this->search_term])
            ->andFilterWhere(['like', 'keyword', $this->keyword])
            ->andFilterWhere(['like', 'keyword_id', $this->keyword_id])
            ->andFilterWhere(['like', 'ad_keyword_status', $this->ad_keyword_status])
            ->andFilterWhere(['like', 'keyword_type', $this->keyword_type])
            ->andFilterWhere(['like', 'match_type', $this->match_type])
            ->andFilterWhere(['like', 'portfolio_id', $this->portfolio_id])
            ->andFilterWhere(['like', 'campaign_name', $this->campaign_name])
            ->andFilterWhere(['like', 'campaign_id', $this->campaign_id])
            ->andFilterWhere(['like', 'campaign_type', $this->campaign_type])
            ->andFilterWhere(['like', 'campaign_status', $this->campaign_status])
            ->andFilterWhere(['like', 'ad_group_name', $this->ad_group_name])
            ->andFilterWhere(['like', 'ad_group_id', $this->ad_group_id])
            ->andFilterWhere(['like', 'marketplace_id', $this->marketplace_id])
            ->andFilterWhere(['like', 'marketplace', $this->marketplace])
            ->andFilterWhere(['like', 'region', $this->region])
            ->andFilterWhere(['like', 'profile_id', $this->profile_id]);

        $query->andWhere(['IN', 'match_type', ['BROAD','PHRASE','EXACT']]);

        $startDate = isset($params['AllSearchTermListSearch']['start_date']) ? $params['AllSearchTermListSearch']['start_date'] : null;
        $endDate = isset($params['AllSearchTermListSearch']['end_date']) ? $params['AllSearchTermListSearch']['end_date'] : null;
        $query->andFilterWhere(['>=', 'report_date', $startDate]);
        $query->andFilterWhere(['<=', 'report_date', $endDate]);

        $orderColumn = isset($params['AllSearchTermListSearch']['order_column']) ? $params['AllSearchTermListSearch']['order_column'] : null;
        $orderValue = isset($params['AllSearchTermListSearch']['order_value']) ? $params['AllSearchTermListSearch']['order_value'] : null;
        $orderSort = SORT_DESC;
        if($orderValue == 'SORT_ASC') {
            $orderSort = SORT_ASC;
        }
        if(!empty($orderColumn) && !empty($orderValue)) {
            if($orderColumn == 'impressions') {
                $query->orderBy(['SUM(impressions)' => $orderSort]);
            } else if($orderColumn == 'clicks') {
                $query->orderBy(['SUM(clicks)' => $orderSort]);
            } else if($orderColumn == 'cost') {
                $query->orderBy(['SUM(cost)' => $orderSort]);
            } else if($orderColumn == 'sales14d') {
                $query->orderBy(['SUM(sales14d)' => $orderSort]);
            } else if($orderColumn == 'RoAS') {
                $query->orderBy(['ROUND(IFNULL((SUM(sales14d)/SUM(cost)), 0), 2)' => $orderSort]);
            } else if($orderColumn == 'ACoS') {
                $query->orderBy(['ROUND(IFNULL((SUM(cost)/SUM(sales14d))*100, 0), 2)' => $orderSort]);
            } else if($orderColumn == 'SPC') {
                $query->orderBy(['ROUND(IFNULL((SUM(sales14d)/SUM(cost)), 0), 2)' => $orderSort]);
            } else if($orderColumn == 'CPC') {
                $query->orderBy(['ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2)' => $orderSort]);
            } else if($orderColumn == 'CPM') {
                $query->orderBy(['ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2)' => $orderSort]);
            } else if($orderColumn == 'SPM') {
                $query->orderBy(['ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2)' => $orderSort]);
            } else if($orderColumn == 'CTR') {
                $query->orderBy(['ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2)' => $orderSort]);
            } else {
                $query->orderBy([$orderColumn => $orderSort]);
            }
        } else {
            $query->orderBy(['id' => SORT_DESC]);
        }

        $query->groupBy(['search_term','keyword_id']);

        if(!empty($params['AllSearchTermListSearch']['metric_filter'])) {
            $metricFilter = Json::decode($params['AllSearchTermListSearch']['metric_filter']);
            $havingConditions = ['AND'];
            foreach ($metricFilter as $index => $filterColumn) {
                if (!empty($filterColumn['attribute']) && !empty($filterColumn['operator'])) {
                    $value = isset($filterColumn['value']) ? $filterColumn['value'] : 0;
                    if(in_array($filterColumn['attribute'], ['clicks', 'impressions', 'spends', 'sales7d', 'spend'])) {
                        if(in_array($filterColumn['attribute'], ['spends', 'spend'])) {
                            $filterColumn['attribute'] = 'cost';
                        }
                        $having = " ROUND(SUM({$filterColumn['attribute']}), 2) {$filterColumn['operator']} {$value} ";
                        $havingConditions[] = $having;
                    }
                    if($filterColumn['attribute'] == 'RoAS') {
                        $having = " ROUND(IFNULL((SUM(sales14d)/SUM(cost)), 0), 2) {$filterColumn['operator']} {$value} ";
                        $havingConditions[] = $having;
                    }
                    if($filterColumn['attribute'] == 'RoAS_per') {
                        $having = " ROUND(IFNULL((SUM(sales14d)/SUM(cost))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                        $havingConditions[] = $having;
                    }
                    if($filterColumn['attribute'] == 'ACoS') {
                        $having = " ROUND(IFNULL((SUM(cost)/SUM(sales14d))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                        $havingConditions[] = $having;
                    }
                    if($filterColumn['attribute'] == 'SPC') {
                        $having = " ROUND(IFNULL((SUM(sales14d)/SUM(clicks)), 0), 2) {$filterColumn['operator']} {$value} ";
                        $havingConditions[] = $having;
                    }
                    if($filterColumn['attribute'] == 'CPC') {
                        $having = " ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) {$filterColumn['operator']} {$value} ";
                        $havingConditions[] = $having;
                    }
                    if($filterColumn['attribute'] == 'CPM') {
                        $having = " ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                        $havingConditions[] = $having;
                    }
                    if($filterColumn['attribute'] == 'SPM') {
                        $having = " ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                        $havingConditions[] = $having;
                    }
                    if($filterColumn['attribute'] == 'CTR') {
                        $having = " ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                        $havingConditions[] = $having;
                    }
                }
            }
            $query->having($havingConditions);
        }

        return $dataProvider;
    }

    public function getAllSearchTermSumData($params)
    {
        $this->load($params);
        $allSearchTermData = AllSearchTermList::find()
            ->select(['IFNULL(SUM(impressions), 0) as impressions', 'IFNULL(SUM(clicks), 0) as clicks',
                'IFNULL(SUM(cost), 0) as cost', 'IFNULL(SUM(sales14d), 0) as sales14d',
                'ROUND(IFNULL((SUM(sales14d)/SUM(cost)), 0), 2) as RoAS', 'ROUND(IFNULL((SUM(cost)/SUM(sales14d))*100, 0), 2) as ACoS',
                'ROUND(IFNULL((SUM(sales14d)/SUM(cost)), 0), 2) as SPC', 'ROUND(IFNULL((SUM(sales14d)/SUM(cost)), 0), 2) as SPC',
                'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) as CPC', 'ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) as CPM',
                'ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) as SPM', 'ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) as CTR']);
        $allSearchTermData->andWhere(['IN', 'match_type', ['BROAD','PHRASE','EXACT']]);
        $startDate = isset($params['AllSearchTermListSearch']['start_date']) ? $params['AllSearchTermListSearch']['start_date'] : null;
        $endDate = isset($params['AllSearchTermListSearch']['end_date']) ? $params['AllSearchTermListSearch']['end_date'] : null;
        $allSearchTermData->andFilterWhere(['>=', 'report_date', $startDate]);
        $allSearchTermData->andFilterWhere(['<=', 'report_date', $endDate]);
        $allSearchTermData->andFilterWhere(['like', 'search_term', $this->search_term])
            ->andFilterWhere(['like', 'keyword', $this->keyword])
            ->andFilterWhere(['like', 'keyword_id', $this->keyword_id])
            ->andFilterWhere(['like', 'ad_keyword_status', $this->ad_keyword_status])
            ->andFilterWhere(['like', 'keyword_type', $this->keyword_type])
            ->andFilterWhere(['like', 'match_type', $this->match_type])
            ->andFilterWhere(['like', 'portfolio_id', $this->portfolio_id])
            ->andFilterWhere(['like', 'campaign_name', $this->campaign_name])
            ->andFilterWhere(['like', 'campaign_id', $this->campaign_id])
            ->andFilterWhere(['like', 'campaign_type', $this->campaign_type])
            ->andFilterWhere(['like', 'campaign_status', $this->campaign_status])
            ->andFilterWhere(['like', 'ad_group_name', $this->ad_group_name])
            ->andFilterWhere(['like', 'ad_group_id', $this->ad_group_id])
            ->andFilterWhere(['like', 'marketplace_id', $this->marketplace_id])
            ->andFilterWhere(['like', 'marketplace', $this->marketplace])
            ->andFilterWhere(['like', 'region', $this->region])
            ->andFilterWhere(['like', 'profile_id', $this->profile_id]);
        $allSearchTermData->groupBy(['search_term','keyword_id']);
        if(!empty($params['AllSearchTermListSearch']['metric_filter'])) {
            $metricFilter = Json::decode($params['AllSearchTermListSearch']['metric_filter']);
            $having = " ";
            foreach ($metricFilter as $index => $filterColumn) {
                if (!empty($filterColumn['attribute']) && !empty($filterColumn['operator'])) {
                    $value = isset($filterColumn['value']) ? $filterColumn['value'] : 0;
                    if(in_array($filterColumn['attribute'], ['clicks', 'impressions', 'spends', 'sales14d', 'spend'])) {
                        if(in_array($filterColumn['attribute'], ['spends', 'spend'])) {
                            $filterColumn['attribute'] = 'cost';
                        }
                        $having .= ($index != 0) ? " AND " : " ";
                        $having .= " ROUND(SUM({$filterColumn['attribute']}), 2) {$filterColumn['operator']} {$value} ";
                    }
                    if($filterColumn['attribute'] == 'RoAS') {
                        $having .= ($index != 0) ? " AND " : " ";
                        $having .= " ROUND(IFNULL((SUM(sales14d)/SUM(cost)), 0), 2) {$filterColumn['operator']} {$value} ";
                    }
                    if($filterColumn['attribute'] == 'RoAS_per') {
                        $having .= ($index != 0) ? " AND " : " ";
                        $having .= " ROUND(IFNULL((SUM(sales14d)/SUM(cost))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                    }
                    if($filterColumn['attribute'] == 'ACoS') {
                        $having .= ($index != 0) ? " AND " : " ";
                        $having .= " ROUND(IFNULL((SUM(cost)/SUM(sales14d))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                    }
                    if($filterColumn['attribute'] == 'SPC') {
                        $having .= ($index != 0) ? " AND " : " ";
                        $having .= " ROUND(IFNULL((SUM(sales14d)/SUM(clicks)), 0), 2) {$filterColumn['operator']} {$value} ";
                    }
                    if($filterColumn['attribute'] == 'CPC') {
                        $having .= ($index != 0) ? " AND " : " ";
                        $having .= " ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) {$filterColumn['operator']} {$value} ";
                    }
                    if($filterColumn['attribute'] == 'CPM') {
                        $having .= ($index != 0) ? " AND " : " ";
                        $having .= " ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                    }
                    if($filterColumn['attribute'] == 'SPM') {
                        $having .= ($index != 0) ? " AND " : " ";
                        $having .= " ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                    }
                    if($filterColumn['attribute'] == 'CTR') {
                        $having .= ($index != 0) ? " AND " : " ";
                        $having .= " ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                    }
                }
            }
            $allSearchTermData->having($having);
        }
        $allSearchTermData = $allSearchTermData->asArray()->all();
        $impressions = round(array_sum(array_column($allSearchTermData, 'impressions')), 2);
        $clicks = round(array_sum(array_column($allSearchTermData, 'clicks')), 2);
        $CTR = ($impressions > 0) ? round((($clicks / $impressions) * 100), 2) : 0;
        $spend = round(array_sum(array_column($allSearchTermData, 'cost')), 2);
        $CPC = ($clicks > 0) ? round($spend / $clicks, 2) : 0;
        $sales = round(array_sum(array_column($allSearchTermData, 'sales14d')), 2);
        $ACoS = ($sales > 0) ? round((($spend / $sales) * 100), 2) : 0;
        $RoAS = ($spend > 0) ? round((($sales / $spend)), 2) : 0;
        $RoASPer = ($spend > 0) ? round((($sales / $spend)*100), 2) : 0;
        $SPC = ($clicks > 0) ? round((($sales / $clicks) * 100), 2) : 0;
        $CPM = ($impressions > 0) ? round((($spend / $impressions) * 1000), 2) : 0;
        $SPM = ($impressions > 0) ? round((($sales / $impressions) * 1000), 2) : 0;
        $sumOnSearchTermData = [
            'impressions' => $impressions,
            'clicks' => $clicks,
            'CTR' => $CTR,
            'cost' => $spend,
            'CPC' => $CPC,
            'sales' => $sales,
            'ACoS' => $ACoS,
            'RoAS' => $RoAS,
            'RoAS_per' => $RoASPer,
            'SPC' => $SPC,
            'CPM' => $CPM,
            'SPM' => $SPM,
        ];
        return $sumOnSearchTermData;
    }

    /**
     * Creates data provider instance with search query applied
     *
     * @param array $params
     *
     * @return ActiveDataProvider
     */
    public function productSearchTerm($params)
    {
        $query = AllSearchTermList::find();

        // add conditions that should always apply here
        $query->select(['id', 'search_term', 'keyword', 'keyword_type', 'portfolio_id',
            'keyword_id', 'ad_keyword_status',
            'campaign_name', 'ad_group_name', 'IFNULL(SUM(clicks), 0) as clicks', 'IFNULL(SUM(cost), 0) as cost',
            'IFNULL(SUM(impressions), 0) as impressions', 'IFNULL(SUM(sales14d), 0) as sales14d',
            'portfolio_name', 'campaign_type', 'ad_group_name', 'campaign_status']);

        $dataProvider = new ActiveDataProvider([
            'query' => $query,
        ]);

        $this->load($params);

        if (!$this->validate()) {
            // uncomment the following line if you do not want to return any records when validation fails
            // $query->where('0=1');
            return $dataProvider;
        }

        // grid filtering conditions
        $query->andFilterWhere([
            'id' => $this->id,
            'report_date' => $this->report_date,
            'keyword_bid' => $this->keyword_bid,
            'impressions' => $this->impressions,
            //'clicks' => $this->clicks,
            'cost' => $this->cost,
            'purchases1d' => $this->purchases1d,
            'purchases7d' => $this->purchases7d,
            'purchases14d' => $this->purchases14d,
            'purchases30d' => $this->purchases30d,
            'sales1d' => $this->sales1d,
            'sales7d' => $this->sales7d,
            'sales14d' => $this->sales14d,
            'sales30d' => $this->sales30d,
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
        ]);

        $query->andFilterWhere(['like', 'search_term', $this->search_term])
            ->andFilterWhere(['like', 'keyword', $this->keyword])
            ->andFilterWhere(['like', 'keyword_id', $this->keyword_id])
            ->andFilterWhere(['like', 'ad_keyword_status', $this->ad_keyword_status])
            ->andFilterWhere(['like', 'keyword_type', $this->keyword_type])
            ->andFilterWhere(['like', 'match_type', $this->match_type])
            ->andFilterWhere(['like', 'portfolio_id', $this->portfolio_id])
            ->andFilterWhere(['like', 'campaign_name', $this->campaign_name])
            ->andFilterWhere(['like', 'campaign_id', $this->campaign_id])
            ->andFilterWhere(['like', 'campaign_type', $this->campaign_type])
            ->andFilterWhere(['like', 'campaign_status', $this->campaign_status])
            ->andFilterWhere(['like', 'ad_group_name', $this->ad_group_name])
            ->andFilterWhere(['like', 'ad_group_id', $this->ad_group_id])
            ->andFilterWhere(['like', 'marketplace_id', $this->marketplace_id])
            ->andFilterWhere(['like', 'marketplace', $this->marketplace])
            ->andFilterWhere(['like', 'region', $this->region])
            ->andFilterWhere(['like', 'profile_id', $this->profile_id]);

        $query->andWhere(['IN', 'match_type', ['TARGETING_EXPRESSION','TARGETING_EXPRESSION_PREDEFINED']]);

        $startDate = isset($params['AllSearchTermListSearch']['start_date']) ? $params['AllSearchTermListSearch']['start_date'] : null;
        $endDate = isset($params['AllSearchTermListSearch']['end_date']) ? $params['AllSearchTermListSearch']['end_date'] : null;
        $query->andFilterWhere(['>=', 'report_date', $startDate]);
        $query->andFilterWhere(['<=', 'report_date', $endDate]);

        $orderColumn = isset($params['AllSearchTermListSearch']['order_column']) ? $params['AllSearchTermListSearch']['order_column'] : null;
        $orderValue = isset($params['AllSearchTermListSearch']['order_value']) ? $params['AllSearchTermListSearch']['order_value'] : null;
        $orderSort = SORT_DESC;
        if($orderValue == 'SORT_ASC') {
            $orderSort = SORT_ASC;
        }
        if(!empty($orderColumn) && !empty($orderValue)) {
            if($orderColumn == 'impressions') {
                $query->orderBy(['SUM(impressions)' => $orderSort]);
            } else if($orderColumn == 'clicks') {
                $query->orderBy(['SUM(clicks)' => $orderSort]);
            } else if($orderColumn == 'cost') {
                $query->orderBy(['SUM(cost)' => $orderSort]);
            } else if($orderColumn == 'sales14d') {
                $query->orderBy(['SUM(sales14d)' => $orderSort]);
            } else if($orderColumn == 'RoAS') {
                $query->orderBy(['ROUND(IFNULL((SUM(sales14d)/SUM(cost)), 0), 2)' => $orderSort]);
            } else if($orderColumn == 'ACoS') {
                $query->orderBy(['ROUND(IFNULL((SUM(cost)/SUM(sales14d))*100, 0), 2)' => $orderSort]);
            } else if($orderColumn == 'SPC') {
                $query->orderBy(['ROUND(IFNULL((SUM(sales14d)/SUM(cost)), 0), 2)' => $orderSort]);
            } else if($orderColumn == 'CPC') {
                $query->orderBy(['ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2)' => $orderSort]);
            } else if($orderColumn == 'CPM') {
                $query->orderBy(['ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2)' => $orderSort]);
            } else if($orderColumn == 'SPM') {
                $query->orderBy(['ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2)' => $orderSort]);
            } else if($orderColumn == 'CTR') {
                $query->orderBy(['ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2)' => $orderSort]);
            } else {
                $query->orderBy([$orderColumn => $orderSort]);
            }
        } else {
            $query->orderBy(['id' => SORT_DESC]);
        }

        $query->groupBy(['search_term','keyword_id']);

        if(!empty($params['AllSearchTermListSearch']['metric_filter'])) {
            $metricFilter = Json::decode($params['AllSearchTermListSearch']['metric_filter']);
            $havingConditions = ['AND'];
            foreach ($metricFilter as $index => $filterColumn) {
                if (!empty($filterColumn['attribute']) && !empty($filterColumn['operator'])) {
                    $value = isset($filterColumn['value']) ? $filterColumn['value'] : 0;
                    if(in_array($filterColumn['attribute'], ['clicks', 'impressions', 'spends', 'sales7d', 'purchases14d', 'cost', 'spend'])) {
                        if(in_array($filterColumn['attribute'], ['spends', 'spend', 'cost'])) {
                            $filterColumn['attribute'] = "cost";
                        }
                        $having = " ROUND(SUM({$filterColumn['attribute']}), 2) {$filterColumn['operator']} {$value} ";
                        $havingConditions[] = $having;
                    }
                    if($filterColumn['attribute'] == 'RoAS') {
                        $having = " ROUND(IFNULL((SUM(sales14d)/SUM(cost)), 0), 2) {$filterColumn['operator']} {$value} ";
                        $havingConditions[] = $having;
                    }
                    if($filterColumn['attribute'] == 'RoAS_per') {
                        $having = " ROUND(IFNULL((SUM(sales14d)/SUM(cost))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                        $havingConditions[] = $having;
                    }
                    if($filterColumn['attribute'] == 'ACoS') {
                        $having = " ROUND(IFNULL((SUM(cost)/SUM(sales14d))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                        $havingConditions[] = $having;
                    }
                    if($filterColumn['attribute'] == 'SPC') {
                        $having = " ROUND(IFNULL((SUM(sales14d)/SUM(clicks)), 0), 2) {$filterColumn['operator']} {$value} ";
                        $havingConditions[] = $having;
                    }
                    if($filterColumn['attribute'] == 'CPC') {
                        $having = " ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) {$filterColumn['operator']} {$value} ";
                        $havingConditions[] = $having;
                    }
                    if($filterColumn['attribute'] == 'CPM') {
                        $having = " ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                        $havingConditions[] = $having;
                    }
                    if($filterColumn['attribute'] == 'SPM') {
                        $having = " ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                        $havingConditions[] = $having;
                    }
                    if($filterColumn['attribute'] == 'CTR') {
                        $having = " ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                        $havingConditions[] = $having;
                    }
                }
            }
            $query->having($havingConditions);
        }

        return $dataProvider;
    }

    public function getAllProductSearchTermSumData($params)
    {
        $this->load($params);
        $allSearchTermData = AllSearchTermList::find()
            ->select(['IFNULL(SUM(impressions), 0) as impressions', 'IFNULL(SUM(clicks), 0) as clicks',
                'IFNULL(SUM(cost), 0) as cost', 'IFNULL(SUM(sales14d), 0) as sales14d',
                'ROUND(IFNULL((SUM(sales14d)/SUM(cost)), 0), 2) as RoAS', 'ROUND(IFNULL((SUM(cost)/SUM(sales14d))*100, 0), 2) as ACoS',
                'ROUND(IFNULL((SUM(sales14d)/SUM(cost)), 0), 2) as SPC', 'ROUND(IFNULL((SUM(sales14d)/SUM(cost)), 0), 2) as SPC',
                'ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) as CPC', 'ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) as CPM',
                'ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) as SPM', 'ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) as CTR']);
        $allSearchTermData->andWhere(['IN', 'match_type', ['TARGETING_EXPRESSION','TARGETING_EXPRESSION_PREDEFINED']]);
        $startDate = isset($params['AllSearchTermListSearch']['start_date']) ? $params['AllSearchTermListSearch']['start_date'] : null;
        $endDate = isset($params['AllSearchTermListSearch']['end_date']) ? $params['AllSearchTermListSearch']['end_date'] : null;
        $allSearchTermData->andFilterWhere(['>=', 'report_date', $startDate]);
        $allSearchTermData->andFilterWhere(['<=', 'report_date', $endDate]);
        $allSearchTermData->andFilterWhere(['like', 'search_term', $this->search_term])
            ->andFilterWhere(['like', 'keyword', $this->keyword])
            ->andFilterWhere(['like', 'keyword_id', $this->keyword_id])
            ->andFilterWhere(['like', 'ad_keyword_status', $this->ad_keyword_status])
            ->andFilterWhere(['like', 'keyword_type', $this->keyword_type])
            ->andFilterWhere(['like', 'match_type', $this->match_type])
            ->andFilterWhere(['like', 'portfolio_id', $this->portfolio_id])
            ->andFilterWhere(['like', 'campaign_name', $this->campaign_name])
            ->andFilterWhere(['like', 'campaign_id', $this->campaign_id])
            ->andFilterWhere(['like', 'campaign_type', $this->campaign_type])
            ->andFilterWhere(['like', 'campaign_status', $this->campaign_status])
            ->andFilterWhere(['like', 'ad_group_name', $this->ad_group_name])
            ->andFilterWhere(['like', 'ad_group_id', $this->ad_group_id])
            ->andFilterWhere(['like', 'marketplace_id', $this->marketplace_id])
            ->andFilterWhere(['like', 'marketplace', $this->marketplace])
            ->andFilterWhere(['like', 'region', $this->region])
            ->andFilterWhere(['like', 'profile_id', $this->profile_id]);
        $allSearchTermData->groupBy(['search_term','keyword_id']);
        if(!empty($params['AllSearchTermListSearch']['metric_filter'])) {
            $metricFilter = Json::decode($params['AllSearchTermListSearch']['metric_filter']);
            $having = " ";
            foreach ($metricFilter as $index => $filterColumn) {
                if (!empty($filterColumn['attribute']) && !empty($filterColumn['operator'])) {
                    $value = isset($filterColumn['value']) ? $filterColumn['value'] : 0;
                    if(in_array($filterColumn['attribute'], ['clicks', 'impressions', 'spends', 'sales14d', 'spend', 'purchases14d', 'cost'])) {
                        if(in_array($filterColumn['attribute'], ['spends', 'spend', 'cost'])) {
                            $filterColumn['attribute'] = "cost";
                        }
                        $having .= ($index != 0) ? " AND " : " ";
                        $having .= " ROUND(SUM({$filterColumn['attribute']}), 2) {$filterColumn['operator']} {$value} ";
                    }
                    if($filterColumn['attribute'] == 'RoAS') {
                        $having .= ($index != 0) ? " AND " : " ";
                        $having .= " ROUND(IFNULL((SUM(sales14d)/SUM(cost)), 0), 2) {$filterColumn['operator']} {$value} ";
                    }
                    if($filterColumn['attribute'] == 'RoAS_per') {
                        $having .= ($index != 0) ? " AND " : " ";
                        $having .= " ROUND(IFNULL((SUM(sales14d)/SUM(cost))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                    }
                    if($filterColumn['attribute'] == 'ACoS') {
                        $having .= ($index != 0) ? " AND " : " ";
                        $having .= " ROUND(IFNULL((SUM(cost)/SUM(sales14d))*100, 0), 2) {$filterColumn['operator']} {$value} ";
                    }
                    if($filterColumn['attribute'] == 'SPC') {
                        $having .= ($index != 0) ? " AND " : " ";
                        $having .= " ROUND(IFNULL((SUM(sales14d)/SUM(clicks)), 0), 2) {$filterColumn['operator']} {$value} ";
                    }
                    if($filterColumn['attribute'] == 'CPC') {
                        $having .= ($index != 0) ? " AND " : " ";
                        $having .= " ROUND(IFNULL((SUM(cost)/SUM(clicks)), 0), 2) {$filterColumn['operator']} {$value} ";
                    }
                    if($filterColumn['attribute'] == 'CPM') {
                        $having .= ($index != 0) ? " AND " : " ";
                        $having .= " ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                    }
                    if($filterColumn['attribute'] == 'SPM') {
                        $having .= ($index != 0) ? " AND " : " ";
                        $having .= " ROUND(IFNULL((SUM(cost)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                    }
                    if($filterColumn['attribute'] == 'CTR') {
                        $having .= ($index != 0) ? " AND " : " ";
                        $having .= " ROUND(IFNULL((SUM(clicks)/SUM(impressions)), 0), 2) {$filterColumn['operator']} {$value} ";
                    }
                }
            }
            $allSearchTermData->having($having);
        }
        $allSearchTermData = $allSearchTermData->asArray()->all();
        $impressions = round(array_sum(array_column($allSearchTermData, 'impressions')), 2);
        $clicks = round(array_sum(array_column($allSearchTermData, 'clicks')), 2);
        $CTR = ($impressions > 0) ? round((($clicks / $impressions) * 100), 2) : 0;
        $spend = round(array_sum(array_column($allSearchTermData, 'cost')), 2);
        $CPC = ($clicks > 0) ? round($spend / $clicks, 2) : 0;
        $sales = round(array_sum(array_column($allSearchTermData, 'sales14d')), 2);
        $ACoS = ($sales > 0) ? round((($spend / $sales) * 100), 2) : 0;
        $RoAS = ($spend > 0) ? round((($sales / $spend)), 2) : 0;
        $RoASPer = ($spend > 0) ? round((($sales / $spend)*100), 2) : 0;
        $SPC = ($clicks > 0) ? round((($sales / $clicks) * 100), 2) : 0;
        $CPM = ($impressions > 0) ? round((($spend / $impressions) * 1000), 2) : 0;
        $SPM = ($impressions > 0) ? round((($sales / $impressions) * 1000), 2) : 0;
        $sumOnSearchTermData = [
            'impressions' => $impressions,
            'clicks' => $clicks,
            'CTR' => $CTR,
            'spend' => $spend,
            'CPC' => $CPC,
            'sales' => $sales,
            'ACoS' => $ACoS,
            'RoAS' => $RoAS,
            'RoAS_per' => $RoASPer,
            'SPC' => $SPC,
            'CPM' => $CPM,
            'SPM' => $SPM,
        ];
        return $sumOnSearchTermData;
    }
}
