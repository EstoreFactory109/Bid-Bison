<?php

namespace app\models;

use yii\base\Model;
use yii\data\ActiveDataProvider;
use app\models\AdvPerformanceReduced;

/**
 * AdvPerformanceReducedSearch represents the model behind the search form of `app\models\AdvPerformanceReduced`.
 */
class AdvPerformanceReducedSearch extends AdvPerformanceReduced
{
    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['id', 'created_at', 'updated_at', 'status'], 'integer'],
            [['date', 'advertising_type', 'previous_start_date', 'previous_end_date', 'current_start_date', 'current_end_date', 'marketplace_id', 'marketplace', 'region'], 'safe'],
            [['previous_sales', 'current_sales'], 'number'],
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
        $query = AdvPerformanceReduced::find();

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
            'date' => $this->date,
            'previous_start_date' => $this->previous_start_date,
            'previous_end_date' => $this->previous_end_date,
            'previous_sales' => $this->previous_sales,
            'current_start_date' => $this->current_start_date,
            'current_end_date' => $this->current_end_date,
            'current_sales' => $this->current_sales,
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
            'status' => $this->status,
        ]);

        $query->andFilterWhere(['like', 'advertising_type', $this->advertising_type])
            ->andFilterWhere(['like', 'marketplace_id', $this->marketplace_id])
            ->andFilterWhere(['like', 'marketplace', $this->marketplace])
            ->andFilterWhere(['like', 'region', $this->region]);

        $query->where('current_sales > previous_sales');

        $startDate = date('Y-m-d', strtotime('-6 days', time()));
        $endDate = date('Y-m-d');

        $query->andWhere(['>=', 'date', $startDate])->andWhere(['<=', 'date', $endDate]);

        $query->orderBy(['date' => SORT_DESC]);

        return $dataProvider;
    }
}
