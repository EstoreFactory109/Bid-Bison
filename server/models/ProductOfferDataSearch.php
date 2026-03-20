<?php

namespace app\models;

use yii\base\Model;
use yii\data\ActiveDataProvider;
use app\models\ProductOfferData;

/**
 * ProductOfferDataSearch represents the model behind the search form of `app\models\ProductOfferData`.
 */
class ProductOfferDataSearch extends ProductOfferData
{
    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['id', 'created_at', 'updated_at', 'status'], 'integer'],
            [['sku', 'asin', 'seller_id', 'buy_box_status', 'reflected_date', 'update_date', 'marketplace_id', 'marketplace', 'region'], 'safe'],
            [['buy_box_price'], 'number'],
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
        $query = ProductOfferData::find();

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
            'buy_box_price' => $this->buy_box_price,
            'reflected_date' => $this->reflected_date,
            'update_date' => $this->update_date,
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
            'status' => $this->status,
        ]);

        $query->andFilterWhere(['like', 'sku', $this->sku])
            ->andFilterWhere(['like', 'asin', $this->asin])
            ->andFilterWhere(['like', 'seller_id', $this->seller_id])
            ->andFilterWhere(['like', 'buy_box_status', $this->buy_box_status])
            ->andFilterWhere(['like', 'marketplace_id', $this->marketplace_id])
            ->andFilterWhere(['like', 'marketplace', $this->marketplace])
            ->andFilterWhere(['like', 'region', $this->region]);

        $query->andWhere(['buy_box_status' => 'False']);

        return $dataProvider;
    }
}
