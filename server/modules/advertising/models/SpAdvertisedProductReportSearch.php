<?php

namespace app\modules\advertising\models;

use yii\base\Model;
use yii\data\ActiveDataProvider;

/**
 * SpAdvertisedProductReportSearch represents the model behind the search form of `app\models\SpAdvertisedProductReport`.
 */
class SpAdvertisedProductReportSearch extends SpAdvertisedProductReport
{
    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['id', 'system_event_process_id', 'brand_id', 'impressions', 'clicks', 'created_at', 'updated_at'], 'integer'],
            [['report_date', 'campaign_budget_currency_code', 'portfolio_id', 'campaign_name', 'campaign_id', 'campaign_status', 'campaign_budget_type', 'ad_group_name', 'ad_group_id', 'ad_id', 'advertised_asin', 'advertised_sku', 'marketplace_id', 'marketplace', 'region', 'profile_id'], 'safe'],
            [['cost_per_click', 'click_through_rate', 'cost', 'spend', 'purchases1d', 'purchases7d', 'purchases14d', 'purchases30d', 'purchases_same_sku1d', 'purchases_same_sku7d', 'purchases_same_sku14d', 'purchases_same_sku30d', 'units_sold_clicks1d', 'units_sold_clicks7d', 'units_sold_clicks14d', 'units_sold_clicks30d', 'sales1d', 'sales7d', 'sales14d', 'sales30d', 'attributed_sales_same_sku1d', 'attributed_sales_same_sku7d', 'attributed_sales_same_sku14d', 'attributed_sales_same_sku30d', 'units_sold_same_sku1d', 'units_sold_same_sku7d', 'units_sold_same_sku14d', 'units_sold_same_sku30d', 'kindle_edition_normalized_pages_read14d', 'kindle_edition_normalized_pages_royalties_14d', 'sales_other_sku7d', 'units_sold_other_sku7d', 'acos_clicks7d', 'acos_clicks14d', 'roas_clicks7d', 'roas_clicks14d', 'campaign_budget_amount'], 'number'],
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
        $query = SpAdvertisedProductReport::find();

        // add conditions that should always apply here
        $query->select(['id', 'campaign_name', 'campaign_status', 'ad_group_name', 'IFNULL(SUM(impressions), 0) as impressions',
            'IFNULL(SUM(clicks), 0) as clicks', 'ROUND(IFNULL(SUM(spend), 0), 2) as spend',
            'ROUND(IFNULL(SUM(sales14d), 0), 2) as sales14d']);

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
            'impressions' => $this->impressions,
            'clicks' => $this->clicks,
            'cost_per_click' => $this->cost_per_click,
            'click_through_rate' => $this->click_through_rate,
            'cost' => $this->cost,
            'spend' => $this->spend,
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
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
        ]);

        $query->andFilterWhere(['like', 'campaign_budget_currency_code', $this->campaign_budget_currency_code])
            ->andFilterWhere(['portfolio_id' => $this->portfolio_id])
            ->andFilterWhere(['like', 'campaign_name', $this->campaign_name])
            ->andFilterWhere(['like', 'campaign_id', $this->campaign_id])
            ->andFilterWhere(['like', 'campaign_status', $this->campaign_status])
            ->andFilterWhere(['like', 'campaign_budget_type', $this->campaign_budget_type])
            ->andFilterWhere(['like', 'ad_group_name', $this->ad_group_name])
            ->andFilterWhere(['like', 'ad_group_id', $this->ad_group_id])
            ->andFilterWhere(['like', 'ad_id', $this->ad_id])
            ->andFilterWhere(['like', 'advertised_asin', $this->advertised_asin])
            ->andFilterWhere(['like', 'advertised_sku', $this->advertised_sku])
            ->andFilterWhere(['like', 'marketplace_id', $this->marketplace_id])
            ->andFilterWhere(['like', 'marketplace', $this->marketplace])
            ->andFilterWhere(['like', 'region', $this->region])
            ->andFilterWhere(['like', 'profile_id', $this->profile_id]);

        $startDate = isset($params['SpAdvertisedProductReportSearch']['start_date']) ? $params['SpAdvertisedProductReportSearch']['start_date'] : null;
        $endDate = isset($params['SpAdvertisedProductReportSearch']['end_date']) ? $params['SpAdvertisedProductReportSearch']['end_date'] : null;
        $query->andFilterWhere(['>=', 'report_date', $startDate]);
        $query->andFilterWhere(['<=', 'report_date', $endDate]);

        $query->groupBy(['campaign_id']);

        return $dataProvider;
    }
}
