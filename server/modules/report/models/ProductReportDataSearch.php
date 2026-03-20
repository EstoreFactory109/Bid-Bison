<?php

namespace app\modules\report\models;

use app\components\DbHelper;
use yii\base\Model;
use yii\data\ActiveDataProvider;
use app\modules\report\models\ProductReportData;
use yii\helpers\ArrayHelper;

/**
 * ProductReportDataSearch represents the model behind the search form of `app\modules\report\models\ProductReportData`.
 */
class ProductReportDataSearch extends ProductReportData
{
    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['id', 'system_event_process_id', 'brand_id', 'vendor_id', 'quantity', 'sales_rank', 'product_id_type', 'created_at', 'updated_at'], 'integer'],
            [['marketplace_id', 'marketplace', 'item_name', 'item_description', 'status', 'listing_id', 'seller_sku', 'universal_sku', 'open_date', 'image_url', 'item_is_marketplace', 'zshop_shipping_fee', 'item_note', 'item_condition', 'zshop_category1', 'zshop_browse_path', 'zshop_storefront_feature', 'asin1', 'asin2', 'asin3', 'will_ship_internationally', 'expedited_shipping', 'zshop_boldface', 'product_id', 'bid_for_featured_placement', 'add_delete', 'pending_quantity', 'fulfillment_channel', 'merchant_shipping_group', 'source'], 'safe'],
            [['price', 'gst_slab', 'cogs', 'product_width', 'product_length', 'product_height', 'product_unit_weight', 'package_weight', 'storage_fee', 'fba_fee', 'commission_fee'], 'number'],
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
        $query = ProductReportData::find();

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
            'vendor_id' => $this->vendor_id,
            'price' => $this->price,
            'gst_slab' => $this->gst_slab,
            'cogs' => $this->cogs,
            'quantity' => $this->quantity,
            'sales_rank' => $this->sales_rank,
            'product_id_type' => $this->product_id_type,
            'product_width' => $this->product_width,
            'product_length' => $this->product_length,
            'product_height' => $this->product_height,
            'product_unit_weight' => $this->product_unit_weight,
            'package_weight' => $this->package_weight,
            'storage_fee' => $this->storage_fee,
            'fba_fee' => $this->fba_fee,
            'commission_fee' => $this->commission_fee,
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
        ]);

        $query->andFilterWhere(['marketplace_id' => $this->marketplace_id])
            ->andFilterWhere(['like', 'marketplace', $this->marketplace])
            ->andFilterWhere(['like', 'item_name', $this->item_name])
            ->andFilterWhere(['like', 'item_description', $this->item_description])
            ->andFilterWhere(['like', 'status', $this->status])
            ->andFilterWhere(['like', 'listing_id', $this->listing_id])
            ->andFilterWhere(['like', 'seller_sku', $this->seller_sku])
            ->andFilterWhere(['like', 'universal_sku', $this->universal_sku])
            ->andFilterWhere(['like', 'open_date', $this->open_date])
            ->andFilterWhere(['like', 'image_url', $this->image_url])
            ->andFilterWhere(['like', 'item_is_marketplace', $this->item_is_marketplace])
            ->andFilterWhere(['like', 'zshop_shipping_fee', $this->zshop_shipping_fee])
            ->andFilterWhere(['like', 'item_note', $this->item_note])
            ->andFilterWhere(['like', 'item_condition', $this->item_condition])
            ->andFilterWhere(['like', 'zshop_category1', $this->zshop_category1])
            ->andFilterWhere(['like', 'zshop_browse_path', $this->zshop_browse_path])
            ->andFilterWhere(['like', 'zshop_storefront_feature', $this->zshop_storefront_feature])
            ->andFilterWhere(['like', 'asin1', $this->asin1])
            ->andFilterWhere(['like', 'asin2', $this->asin2])
            ->andFilterWhere(['like', 'asin3', $this->asin3])
            ->andFilterWhere(['like', 'will_ship_internationally', $this->will_ship_internationally])
            ->andFilterWhere(['like', 'expedited_shipping', $this->expedited_shipping])
            ->andFilterWhere(['like', 'zshop_boldface', $this->zshop_boldface])
            ->andFilterWhere(['like', 'product_id', $this->product_id])
            ->andFilterWhere(['like', 'bid_for_featured_placement', $this->bid_for_featured_placement])
            ->andFilterWhere(['like', 'add_delete', $this->add_delete])
            ->andFilterWhere(['like', 'pending_quantity', $this->pending_quantity])
            ->andFilterWhere(['like', 'fulfillment_channel', $this->fulfillment_channel])
            ->andFilterWhere(['like', 'merchant_shipping_group', $this->merchant_shipping_group])
            ->andFilterWhere(['like', 'source', $this->source]);

        if(!empty($params['ProductReportDataSearch']['type'])) {
            if($params['ProductReportDataSearch']['type'] == "out_of_stock") {
                $query->andWhere(['stock_availability' => 0]);
            } elseif ($params['ProductReportDataSearch']['type'] == "ineligible_ads") {
                $query->andWhere(['<>', 'ineligible_status', "ELIGIBLE"]);
            } elseif ($params['ProductReportDataSearch']['type'] == "diff_sku_of_same_asin") {
                $asins = isset($params['ProductReportDataSearch']['asins']) ? $params['ProductReportDataSearch']['asins'] : [];
                $query->andWhere(['in', 'asin1', $asins]);
            } elseif ($params['ProductReportDataSearch']['type'] == "sales_price_changes") {
                $query->andWhere("price != new_price");
            } elseif ($params['ProductReportDataSearch']['type'] == "non_advertised") {
                $query->andWhere(['is_non_advertised' => 1]);
            } elseif ($params['ProductReportDataSearch']['type'] == "product_issue_duration") {
                $query->andWhere(['<>', 'status', 'Active']);
            }
        }

        if(!empty($params['ProductReportDataSearch']['search'])) {
            $search = $params['ProductReportDataSearch']['search'];
            $query->andFilterWhere([
                'OR',
                ['like', 'item_name', $search],
                ['like', 'seller_sku', $search],
                ['like', 'asin1', $search]
            ]);
        }

        $query->orderBy(['open_date' =>SORT_DESC]);

        return $dataProvider;
    }

    public function getDiffSkuOfSameAsinProduct($user, $marketplaceId = null)
    {
        $asins = [];
        if(!empty($user->db_name)) {
            if(!empty($user->db_name)) {
                $dbHelperObj = (new DbHelper());
                $dbConnection = $dbHelperObj->getUserDBConnection($user);
                $dbConnection->open();

                $productData = $dbConnection->createCommand("SELECT asin1 
                FROM `product_report_data` 
                WHERE marketplace_id = '{$marketplaceId}' 
                GROUP BY asin1 HAVING COUNT(DISTINCT seller_sku) > 1 ")->queryAll();

                $dbConnection->close();
                $asins = ArrayHelper::getColumn($productData, 'asin1');
            }
        }
        return $asins;
    }
}
