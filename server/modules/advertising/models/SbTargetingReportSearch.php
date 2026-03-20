<?php

namespace app\modules\advertising\models;

use yii\base\Model;
use yii\data\ActiveDataProvider;

/**
 * SbTargetingReportSearch represents the model behind the search form of `app\models\SbTargetingReport`.
 */
class SbTargetingReportSearch extends SbTargetingReport
{
    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['id', 'system_event_process_id', 'brand_id', 'add_to_cart', 'add_to_cart_clicks', 'branded_searches', 'branded_searches_clicks', 'clicks', 'units_sold', 'detail_page_views', 'detail_page_views_clicks', 'impressions', 'new_to_brand_detail_page_views', 'new_to_brand_detail_page_views_clicks', 'new_to_brand_purchases', 'new_to_brand_purchases_clicks', 'new_to_brand_units_sold', 'new_to_brand_units_sold_clicks', 'purchases', 'purchases_clicks', 'purchases_promoted', 'targeting_id', 'created_at', 'updated_at'], 'integer'],
            [['report_date', 'ad_group_id', 'ad_group_name', 'campaign_budget_currency_code', 'campaign_budget_type', 'campaign_id', 'campaign_name', 'campaign_status', 'cost_type', 'keyword_id', 'ad_keyword_status', 'keyword_text', 'keyword_type', 'match_type', 'targeting_expression', 'targeting_text', 'targeting_type', 'marketplace_id', 'marketplace', 'profile_id'], 'safe'],
            [['add_to_cart_rate', 'campaign_budget_amount', 'cost', 'e_cp_add_to_cart', 'keyword_bid', 'new_to_brand_detail_page_view_rate', 'new_to_brand_ecp_detail_page_view', 'new_to_brand_purchases_percentage', 'new_to_brand_purchases_rate', 'new_to_brand_sales', 'new_to_brand_sales_clicks', 'new_to_brand_sales_percentage', 'new_to_brand_units_sold_percentage', 'sales', 'sales_clicks', 'sales_promoted', 'top_of_search_impression_share'], 'number'],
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
        $query = SbTargetingReport::find();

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
            'report_date' => $this->report_date,
            'add_to_cart' => $this->add_to_cart,
            'add_to_cart_clicks' => $this->add_to_cart_clicks,
            'add_to_cart_rate' => $this->add_to_cart_rate,
            'branded_searches' => $this->branded_searches,
            'branded_searches_clicks' => $this->branded_searches_clicks,
            'campaign_budget_amount' => $this->campaign_budget_amount,
            'clicks' => $this->clicks,
            'units_sold' => $this->units_sold,
            'cost' => $this->cost,
            'detail_page_views' => $this->detail_page_views,
            'detail_page_views_clicks' => $this->detail_page_views_clicks,
            'e_cp_add_to_cart' => $this->e_cp_add_to_cart,
            'impressions' => $this->impressions,
            'keyword_bid' => $this->keyword_bid,
            'new_to_brand_detail_page_view_rate' => $this->new_to_brand_detail_page_view_rate,
            'new_to_brand_detail_page_views' => $this->new_to_brand_detail_page_views,
            'new_to_brand_detail_page_views_clicks' => $this->new_to_brand_detail_page_views_clicks,
            'new_to_brand_ecp_detail_page_view' => $this->new_to_brand_ecp_detail_page_view,
            'new_to_brand_purchases' => $this->new_to_brand_purchases,
            'new_to_brand_purchases_clicks' => $this->new_to_brand_purchases_clicks,
            'new_to_brand_purchases_percentage' => $this->new_to_brand_purchases_percentage,
            'new_to_brand_purchases_rate' => $this->new_to_brand_purchases_rate,
            'new_to_brand_sales' => $this->new_to_brand_sales,
            'new_to_brand_sales_clicks' => $this->new_to_brand_sales_clicks,
            'new_to_brand_sales_percentage' => $this->new_to_brand_sales_percentage,
            'new_to_brand_units_sold' => $this->new_to_brand_units_sold,
            'new_to_brand_units_sold_clicks' => $this->new_to_brand_units_sold_clicks,
            'new_to_brand_units_sold_percentage' => $this->new_to_brand_units_sold_percentage,
            'purchases' => $this->purchases,
            'purchases_clicks' => $this->purchases_clicks,
            'purchases_promoted' => $this->purchases_promoted,
            'sales' => $this->sales,
            'sales_clicks' => $this->sales_clicks,
            'sales_promoted' => $this->sales_promoted,
            'targeting_id' => $this->targeting_id,
            'top_of_search_impression_share' => $this->top_of_search_impression_share,
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
        ]);

        $query->andFilterWhere(['like', 'ad_group_id', $this->ad_group_id])
            ->andFilterWhere(['like', 'ad_group_name', $this->ad_group_name])
            ->andFilterWhere(['like', 'campaign_budget_currency_code', $this->campaign_budget_currency_code])
            ->andFilterWhere(['like', 'campaign_budget_type', $this->campaign_budget_type])
            ->andFilterWhere(['like', 'campaign_id', $this->campaign_id])
            ->andFilterWhere(['like', 'campaign_name', $this->campaign_name])
            ->andFilterWhere(['like', 'campaign_status', $this->campaign_status])
            ->andFilterWhere(['like', 'cost_type', $this->cost_type])
            ->andFilterWhere(['like', 'keyword_id', $this->keyword_id])
            ->andFilterWhere(['like', 'ad_keyword_status', $this->ad_keyword_status])
            ->andFilterWhere(['like', 'keyword_text', $this->keyword_text])
            ->andFilterWhere(['like', 'keyword_type', $this->keyword_type])
            ->andFilterWhere(['like', 'match_type', $this->match_type])
            ->andFilterWhere(['like', 'targeting_expression', $this->targeting_expression])
            ->andFilterWhere(['like', 'targeting_text', $this->targeting_text])
            ->andFilterWhere(['like', 'targeting_type', $this->targeting_type])
            ->andFilterWhere(['like', 'marketplace_id', $this->marketplace_id])
            ->andFilterWhere(['like', 'marketplace', $this->marketplace])
            ->andFilterWhere(['like', 'profile_id', $this->profile_id]);

        return $dataProvider;
    }
}
