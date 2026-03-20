<?php

namespace app\modules\advertising\models;

use yii\base\Model;
use yii\data\ActiveDataProvider;

/**
 * SpKeywordsReportSearch represents the model behind the search form of `app\models\SpKeywordsReport`.
 */
class SpKeywordsReportSearch extends SpKeywordsReport
{
    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['id', 'system_event_process_id', 'brand_id', 'impressions', 'clicks', 'created_at', 'updated_at'], 'integer'],
            [['report_date', 'keyword_id', 'keyword', 'campaign_budget_currency_code', 'portfolio_id', 'campaign_name', 'campaign_id', 'campaign_status', 'campaign_budget_type', 'ad_group_name', 'ad_group_id', 'keyword_type', 'match_type', 'targeting', 'ad_keyword_status', 'marketplace_id', 'marketplace', 'region', 'profile_id'], 'safe'],
            [['cost_per_click', 'click_through_rate', 'cost', 'purchases1d', 'purchases7d', 'purchases14d', 'purchases30d', 'purchases_same_sku1d', 'purchases_same_sku7d', 'purchases_same_sku14d', 'purchases_same_sku30d', 'units_sold_clicks1d', 'units_sold_clicks7d', 'units_sold_clicks14d', 'units_sold_clicks30d', 'sales1d', 'sales7d', 'sales14d', 'sales30d', 'attributed_sales_same_sku1d', 'attributed_sales_same_sku7d', 'attributed_sales_same_sku14d', 'attributed_sales_same_sku30d', 'units_sold_same_sku1d', 'units_sold_same_sku7d', 'units_sold_same_sku14d', 'units_sold_same_sku30d', 'kindle_edition_normalized_pages_read14d', 'kindle_edition_normalized_pages_royalties_14d', 'sales_other_sku7d', 'units_sold_other_sku7d', 'acos_clicks7d', 'acos_clicks14d', 'roas_clicks7d', 'roas_clicks14d', 'campaign_budget_amount', 'keyword_bid'], 'number'],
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
        $query = SpKeywordsReport::find();

        // add conditions that should always apply here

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
            'system_event_process_id' => $this->system_event_process_id,
            'brand_id' => $this->brand_id,
            'impressions' => $this->impressions,
            'clicks' => $this->clicks,
            'cost_per_click' => $this->cost_per_click,
            'click_through_rate' => $this->click_through_rate,
            'cost' => $this->cost,
            'purchases1d' => $this->purchases1d,
            'purchases7d' => $this->purchases7d,
            'purchases14d' => $this->purchases14d,
            'purchases30d' => $this->purchases30d,
            'purchases_same_sku1d' => $this->purchases_same_sku1d,
            'purchases_same_sku7d' => $this->purchases_same_sku7d,
            'purchases_same_sku14d' => $this->purchases_same_sku14d,
            'purchases_same_sku30d' => $this->purchases_same_sku30d,
            'units_sold_clicks1d' => $this->units_sold_clicks1d,
            'units_sold_clicks7d' => $this->units_sold_clicks7d,
            'units_sold_clicks14d' => $this->units_sold_clicks14d,
            'units_sold_clicks30d' => $this->units_sold_clicks30d,
            'sales1d' => $this->sales1d,
            'sales7d' => $this->sales7d,
            'sales14d' => $this->sales14d,
            'sales30d' => $this->sales30d,
            'attributed_sales_same_sku1d' => $this->attributed_sales_same_sku1d,
            'attributed_sales_same_sku7d' => $this->attributed_sales_same_sku7d,
            'attributed_sales_same_sku14d' => $this->attributed_sales_same_sku14d,
            'attributed_sales_same_sku30d' => $this->attributed_sales_same_sku30d,
            'units_sold_same_sku1d' => $this->units_sold_same_sku1d,
            'units_sold_same_sku7d' => $this->units_sold_same_sku7d,
            'units_sold_same_sku14d' => $this->units_sold_same_sku14d,
            'units_sold_same_sku30d' => $this->units_sold_same_sku30d,
            'kindle_edition_normalized_pages_read14d' => $this->kindle_edition_normalized_pages_read14d,
            'kindle_edition_normalized_pages_royalties_14d' => $this->kindle_edition_normalized_pages_royalties_14d,
            'sales_other_sku7d' => $this->sales_other_sku7d,
            'units_sold_other_sku7d' => $this->units_sold_other_sku7d,
            'acos_clicks7d' => $this->acos_clicks7d,
            'acos_clicks14d' => $this->acos_clicks14d,
            'roas_clicks7d' => $this->roas_clicks7d,
            'roas_clicks14d' => $this->roas_clicks14d,
            'campaign_budget_amount' => $this->campaign_budget_amount,
            'keyword_bid' => $this->keyword_bid,
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
        ]);

        $query->andFilterWhere(['like', 'keyword_id', $this->keyword_id])
            ->andFilterWhere(['like', 'keyword', $this->keyword])
            ->andFilterWhere(['like', 'campaign_budget_currency_code', $this->campaign_budget_currency_code])
            ->andFilterWhere(['like', 'portfolio_id', $this->portfolio_id])
            ->andFilterWhere(['like', 'campaign_name', $this->campaign_name])
            ->andFilterWhere(['like', 'campaign_id', $this->campaign_id])
            ->andFilterWhere(['like', 'campaign_status', $this->campaign_status])
            ->andFilterWhere(['like', 'campaign_budget_type', $this->campaign_budget_type])
            ->andFilterWhere(['like', 'ad_group_name', $this->ad_group_name])
            ->andFilterWhere(['like', 'ad_group_id', $this->ad_group_id])
            ->andFilterWhere(['like', 'keyword_type', $this->keyword_type])
            ->andFilterWhere(['like', 'match_type', $this->match_type])
            ->andFilterWhere(['like', 'targeting', $this->targeting])
            ->andFilterWhere(['like', 'ad_keyword_status', $this->ad_keyword_status])
            ->andFilterWhere(['marketplace_id' => $this->marketplace_id])
            ->andFilterWhere(['like', 'marketplace', $this->marketplace])
            ->andFilterWhere(['like', 'region', $this->region])
            ->andFilterWhere(['like', 'profile_id', $this->profile_id]);

        $query->groupBy(['campaign_id','keyword']);
        //$query->andWhere(['report_date' => $params['SpKeywordsReportSearch']['report_date']]);

        return $dataProvider;
    }

    public function getKeywordList($campaignIds = [], $adGroupIds = [], $keywordTypes = [], $keywords = [], $type = null, $search = null)
    {
        $keywordList = SpKeywordsReport::find()->select(['id','keyword_id','keyword','campaign_name','campaign_id',
            'ad_group_name','ad_group_id','keyword_type'])
            ->andFilterWhere(['in', 'campaign_id', $campaignIds])->andFilterWhere(['in', 'ad_group_id', $adGroupIds])
            ->andFilterWhere(['in', 'keyword_type', $keywordTypes])->andFilterWhere(['in', 'keyword', $keywords])
            ->andFilterWhere(['like', 'keyword', $search]);
        if($type == "ad_group") {
            $keywordList->groupBy(['ad_group_id']);
        } else if($type == "keyword_type") {
            $keywordList->groupBy(['ad_group_id', 'keyword_type']);
        } else if($type == "keyword") {
            $keywordList->groupBy(['ad_group_id', 'keyword_id']);
        } else {
            $keywordList->groupBy(['campaign_id']);
        }
        $keywordList = $keywordList->asArray()->all();
        array_walk($keywordList, function(&$items) {
            $items['campaign_type'] = "SPONSORED_PRODUCTS";
        });
        return $keywordList;
    }

}
