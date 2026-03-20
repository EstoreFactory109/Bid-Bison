<?php

namespace app\modules\advertising\models;

use yii\base\Model;
use yii\data\ActiveDataProvider;

/**
 * SdTargetingReportSearch represents the model behind the search form of `app\models\SdTargetingReport`.
 */
class SdTargetingReportSearch extends SdTargetingReport
{
    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['id', 'system_event_process_id', 'brand_id', 'add_to_cart', 'add_to_cart_clicks', 'add_to_cart_views', 'branded_searches', 'branded_searches_clicks', 'branded_searches_views', 'clicks', 'detail_page_views', 'detail_page_views_clicks', 'impressions', 'impressions_views', 'lead_form_opens', 'leads', 'link_outs', 'new_to_brand_purchases', 'new_to_brand_purchases_clicks', 'new_to_brand_sales', 'new_to_brand_units_sold', 'new_to_brand_units_sold_clicks', 'purchases', 'purchases_clicks', 'purchases_promoted_clicks', 'units_sold', 'units_sold_clicks', 'video_complete_views', 'new_to_brand_detail_page_view_clicks', 'new_to_brand_detail_page_views', 'new_to_brand_detail_page_view_views', 'new_to_brand_ecp_detail_page_view', 'video_first_quartile_views', 'video_third_quartile_views', 'video_unmutes', 'created_at', 'updated_at'], 'integer'],
            [['report_date', 'ad_group_id', 'ad_group_name', 'campaign_budget_currency_code', 'campaign_id', 'campaign_name', 'targeting_expression', 'targeting_id', 'targeting_text', 'ad_keyword_status', 'marketplace_id', 'marketplace', 'profile_id'], 'safe'],
            [['add_to_cart_rate', 'branded_search_rate', 'cost', 'e_cp_add_to_cart', 'e_cp_brand_search', 'new_to_brand_sales_clicks', 'sales', 'sales_clicks', 'sales_promoted_clicks', 'new_to_brand_detail_page_view_rate', 'video_midpoint_views', 'view_ability_rate', 'view_click_through_rate'], 'number'],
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
        $query = SdTargetingReport::find();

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
            'add_to_cart_views' => $this->add_to_cart_views,
            'branded_searches' => $this->branded_searches,
            'branded_searches_clicks' => $this->branded_searches_clicks,
            'branded_searches_views' => $this->branded_searches_views,
            'branded_search_rate' => $this->branded_search_rate,
            'clicks' => $this->clicks,
            'cost' => $this->cost,
            'detail_page_views' => $this->detail_page_views,
            'detail_page_views_clicks' => $this->detail_page_views_clicks,
            'e_cp_add_to_cart' => $this->e_cp_add_to_cart,
            'e_cp_brand_search' => $this->e_cp_brand_search,
            'impressions' => $this->impressions,
            'impressions_views' => $this->impressions_views,
            'lead_form_opens' => $this->lead_form_opens,
            'leads' => $this->leads,
            'link_outs' => $this->link_outs,
            'new_to_brand_purchases' => $this->new_to_brand_purchases,
            'new_to_brand_purchases_clicks' => $this->new_to_brand_purchases_clicks,
            'new_to_brand_sales' => $this->new_to_brand_sales,
            'new_to_brand_sales_clicks' => $this->new_to_brand_sales_clicks,
            'new_to_brand_units_sold' => $this->new_to_brand_units_sold,
            'new_to_brand_units_sold_clicks' => $this->new_to_brand_units_sold_clicks,
            'purchases' => $this->purchases,
            'purchases_clicks' => $this->purchases_clicks,
            'purchases_promoted_clicks' => $this->purchases_promoted_clicks,
            'sales' => $this->sales,
            'sales_clicks' => $this->sales_clicks,
            'sales_promoted_clicks' => $this->sales_promoted_clicks,
            'units_sold' => $this->units_sold,
            'units_sold_clicks' => $this->units_sold_clicks,
            'video_complete_views' => $this->video_complete_views,
            'new_to_brand_detail_page_view_clicks' => $this->new_to_brand_detail_page_view_clicks,
            'new_to_brand_detail_page_view_rate' => $this->new_to_brand_detail_page_view_rate,
            'new_to_brand_detail_page_views' => $this->new_to_brand_detail_page_views,
            'new_to_brand_detail_page_view_views' => $this->new_to_brand_detail_page_view_views,
            'new_to_brand_ecp_detail_page_view' => $this->new_to_brand_ecp_detail_page_view,
            'video_first_quartile_views' => $this->video_first_quartile_views,
            'video_midpoint_views' => $this->video_midpoint_views,
            'video_third_quartile_views' => $this->video_third_quartile_views,
            'video_unmutes' => $this->video_unmutes,
            'view_ability_rate' => $this->view_ability_rate,
            'view_click_through_rate' => $this->view_click_through_rate,
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
        ]);

        $query->andFilterWhere(['like', 'ad_group_id', $this->ad_group_id])
            ->andFilterWhere(['like', 'ad_group_name', $this->ad_group_name])
            ->andFilterWhere(['like', 'campaign_budget_currency_code', $this->campaign_budget_currency_code])
            ->andFilterWhere(['like', 'campaign_id', $this->campaign_id])
            ->andFilterWhere(['like', 'campaign_name', $this->campaign_name])
            ->andFilterWhere(['like', 'targeting_expression', $this->targeting_expression])
            ->andFilterWhere(['like', 'targeting_id', $this->targeting_id])
            ->andFilterWhere(['like', 'targeting_text', $this->targeting_text])
            ->andFilterWhere(['like', 'ad_keyword_status', $this->ad_keyword_status])
            ->andFilterWhere(['like', 'marketplace_id', $this->marketplace_id])
            ->andFilterWhere(['like', 'marketplace', $this->marketplace])
            ->andFilterWhere(['like', 'profile_id', $this->profile_id]);

        return $dataProvider;
    }
}
