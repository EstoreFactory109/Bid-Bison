<?php

namespace app\modules\report\models;

use yii\base\Model;
use yii\data\ActiveDataProvider;
use app\modules\report\models\OrderReportData;

/**
 * OrderReportDataSearch represents the model behind the search form of `app\modules\report\models\OrderReportData`.
 */
class OrderReportDataSearch extends OrderReportData
{
    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['id', 'system_event_process_id', 'brand_id', 'quantity', 'created_at', 'updated_at', 'status'], 'integer'],
            [['amazon_order_id', 'merchant_order_id', 'purchase_date', 'purchase_date_n', 'last_updated_date', 'order_status', 'item_status', 'fulfillment_channel', 'sales_channel', 'order_channel', 'url', 'ship_service_level', 'product_name', 'sku', 'asin', 'currency', 'vat_type', 'ship_city', 'ship_state', 'ship_postal_code', 'ship_country', 'promotion_ids', 'is_business_order', 'purchase_order_number', 'price_designation', 'region', 'marketplace_id', 'marketplace'], 'safe'],
            [['item_cog', 'item_vat', 'item_price', 'item_tax', 'shipping_price', 'shipping_tax', 'gift_wrap_price', 'gift_wrap_tax', 'item_promotion_discount', 'ship_promotion_discount'], 'number'],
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
        $query = OrderReportData::find();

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
            'purchase_date_n' => $this->purchase_date_n,
            'quantity' => $this->quantity,
            'item_cog' => $this->item_cog,
            'item_vat' => $this->item_vat,
            'item_price' => $this->item_price,
            'item_tax' => $this->item_tax,
            'shipping_price' => $this->shipping_price,
            'shipping_tax' => $this->shipping_tax,
            'gift_wrap_price' => $this->gift_wrap_price,
            'gift_wrap_tax' => $this->gift_wrap_tax,
            'item_promotion_discount' => $this->item_promotion_discount,
            'ship_promotion_discount' => $this->ship_promotion_discount,
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
            'status' => $this->status,
        ]);

        $query->andFilterWhere(['like', 'amazon_order_id', $this->amazon_order_id])
            ->andFilterWhere(['like', 'merchant_order_id', $this->merchant_order_id])
            ->andFilterWhere(['like', 'purchase_date', $this->purchase_date])
            ->andFilterWhere(['like', 'last_updated_date', $this->last_updated_date])
            ->andFilterWhere(['like', 'order_status', $this->order_status])
            ->andFilterWhere(['like', 'item_status', $this->item_status])
            ->andFilterWhere(['like', 'fulfillment_channel', $this->fulfillment_channel])
            ->andFilterWhere(['like', 'sales_channel', $this->sales_channel])
            ->andFilterWhere(['like', 'order_channel', $this->order_channel])
            ->andFilterWhere(['like', 'url', $this->url])
            ->andFilterWhere(['like', 'ship_service_level', $this->ship_service_level])
            ->andFilterWhere(['like', 'product_name', $this->product_name])
            ->andFilterWhere(['like', 'sku', $this->sku])
            ->andFilterWhere(['like', 'asin', $this->asin])
            ->andFilterWhere(['like', 'currency', $this->currency])
            ->andFilterWhere(['like', 'vat_type', $this->vat_type])
            ->andFilterWhere(['like', 'ship_city', $this->ship_city])
            ->andFilterWhere(['like', 'ship_state', $this->ship_state])
            ->andFilterWhere(['like', 'ship_postal_code', $this->ship_postal_code])
            ->andFilterWhere(['like', 'ship_country', $this->ship_country])
            ->andFilterWhere(['like', 'promotion_ids', $this->promotion_ids])
            ->andFilterWhere(['like', 'is_business_order', $this->is_business_order])
            ->andFilterWhere(['like', 'purchase_order_number', $this->purchase_order_number])
            ->andFilterWhere(['like', 'price_designation', $this->price_designation])
            ->andFilterWhere(['like', 'region', $this->region])
            ->andFilterWhere(['like', 'marketplace_id', $this->marketplace_id])
            ->andFilterWhere(['like', 'marketplace', $this->marketplace]);

        return $dataProvider;
    }
}
