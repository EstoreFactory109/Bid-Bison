<?php

namespace app\modules\advertising\models;

use yii\base\Model;
use yii\data\ActiveDataProvider;

/**
 * SdProductAdsReportSearch represents the model behind the search form of `app\models\SdProductAdsReport`.
 */
class SdProductAdsReportSearch extends SdProductAdsReport
{
    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['id', 'system_event_process_id', 'brand_id', 'impressions', 'clicks', 'created_at', 'updated_at'], 'integer'],
            [['report_date', 'tactic_name', 'tactic_type', 'campaign_name', 'campaign_id', 'group_id', 'group_name', 'ad_id', 'currency', 'sku', 'asin', 'marketplace_id', 'marketplace', 'region', 'profile_id'], 'safe'],
            [['cost', 'attributed_conversions1d', 'attributed_conversions7d', 'attributed_conversions14d', 'attributed_conversions30d', 'attributed_conversions_1d_same_sku', 'attributed_conversions_7d_same_sku', 'attributed_conversions_14d_same_sku', 'attributed_conversions_30d_same_sku', 'attributed_units_ordered1d', 'attributed_units_ordered7d', 'attributed_units_ordered14d', 'attributed_units_ordered30d', 'attributed_sales1d', 'attributed_sales7d', 'attributed_sales14d', 'attributed_sales30d', 'attributed_sales_1d_same_sku', 'attributed_sales_7d_same_sku', 'attributed_sales_14d_same_sku', 'attributed_sales_30d_same_sku'], 'number'],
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
        $query = SdProductAdsReport::find();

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
            'impressions' => $this->impressions,
            'clicks' => $this->clicks,
            'cost' => $this->cost,
            'attributed_conversions1d' => $this->attributed_conversions1d,
            'attributed_conversions7d' => $this->attributed_conversions7d,
            'attributed_conversions14d' => $this->attributed_conversions14d,
            'attributed_conversions30d' => $this->attributed_conversions30d,
            'attributed_conversions_1d_same_sku' => $this->attributed_conversions_1d_same_sku,
            'attributed_conversions_7d_same_sku' => $this->attributed_conversions_7d_same_sku,
            'attributed_conversions_14d_same_sku' => $this->attributed_conversions_14d_same_sku,
            'attributed_conversions_30d_same_sku' => $this->attributed_conversions_30d_same_sku,
            'attributed_units_ordered1d' => $this->attributed_units_ordered1d,
            'attributed_units_ordered7d' => $this->attributed_units_ordered7d,
            'attributed_units_ordered14d' => $this->attributed_units_ordered14d,
            'attributed_units_ordered30d' => $this->attributed_units_ordered30d,
            'attributed_sales1d' => $this->attributed_sales1d,
            'attributed_sales7d' => $this->attributed_sales7d,
            'attributed_sales14d' => $this->attributed_sales14d,
            'attributed_sales30d' => $this->attributed_sales30d,
            'attributed_sales_1d_same_sku' => $this->attributed_sales_1d_same_sku,
            'attributed_sales_7d_same_sku' => $this->attributed_sales_7d_same_sku,
            'attributed_sales_14d_same_sku' => $this->attributed_sales_14d_same_sku,
            'attributed_sales_30d_same_sku' => $this->attributed_sales_30d_same_sku,
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
        ]);

        $query->andFilterWhere(['like', 'tactic_name', $this->tactic_name])
            ->andFilterWhere(['like', 'tactic_type', $this->tactic_type])
            ->andFilterWhere(['like', 'campaign_name', $this->campaign_name])
            ->andFilterWhere(['like', 'campaign_id', $this->campaign_id])
            ->andFilterWhere(['like', 'group_id', $this->group_id])
            ->andFilterWhere(['like', 'group_name', $this->group_name])
            ->andFilterWhere(['like', 'ad_id', $this->ad_id])
            ->andFilterWhere(['like', 'currency', $this->currency])
            ->andFilterWhere(['like', 'sku', $this->sku])
            ->andFilterWhere(['like', 'asin', $this->asin])
            ->andFilterWhere(['like', 'marketplace_id', $this->marketplace_id])
            ->andFilterWhere(['like', 'marketplace', $this->marketplace])
            ->andFilterWhere(['like', 'region', $this->region])
            ->andFilterWhere(['like', 'profile_id', $this->profile_id]);

        return $dataProvider;
    }
}
