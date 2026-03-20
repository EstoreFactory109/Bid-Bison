<?php

namespace app\models;

use yii\base\Model;
use yii\data\ActiveDataProvider;
use app\models\DayPartingConfiguration;

/**
 * DayPartingConfigurationSearch represents the model behind the search form of `app\models\DayPartingConfiguration`.
 */
class DayPartingConfigurationSearch extends DayPartingConfiguration
{
    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['id', 'day_parting_id', 'created_at', 'updated_at', 'status'], 'integer'],
            [['campaign_type', 'campaign_name', 'campaign_id', 'day_name', 'time_value', 'marketplace_id', 'marketplace', 'region'], 'safe'],
            [['cell_value'], 'number'],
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
        $query = DayPartingConfiguration::find();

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
            'day_parting_id' => $this->day_parting_id,
            'cell_value' => $this->cell_value,
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
            'status' => $this->status,
        ]);

        $query->andFilterWhere(['like', 'campaign_type', $this->campaign_type])
            ->andFilterWhere(['like', 'campaign_name', $this->campaign_name])
            ->andFilterWhere(['like', 'campaign_id', $this->campaign_id])
            ->andFilterWhere(['like', 'day_name', $this->day_name])
            ->andFilterWhere(['like', 'time_value', $this->time_value])
            ->andFilterWhere(['like', 'marketplace_id', $this->marketplace_id])
            ->andFilterWhere(['like', 'marketplace', $this->marketplace])
            ->andFilterWhere(['like', 'region', $this->region]);

        return $dataProvider;
    }
}
