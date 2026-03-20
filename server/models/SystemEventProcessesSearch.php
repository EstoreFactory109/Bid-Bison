<?php

namespace app\models;

use yii\base\Model;
use yii\data\ActiveDataProvider;
use app\models\SystemEventProcesses;

/**
 * SystemEventProcessesSearch represents the model behind the search form of `app\models\SystemEventProcesses`.
 */
class SystemEventProcessesSearch extends SystemEventProcesses
{
    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['id', 'user_data_scheduler_id', 'priority', 'retry_count', 'is_dependent', 'status', 'created_at', 'updated_at'], 'integer'],
            [['event_date', 'event_name', 'event_type', 'event_status', 'event_details', 'execution_time', 'marketplace', 'marketplace_id', 'note', 'filter_date'], 'safe'],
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
        $query = SystemEventProcesses::find();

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
            'user_data_scheduler_id' => $this->user_data_scheduler_id,
            'event_date' => $this->event_date,
            'priority' => $this->priority,
            'retry_count' => $this->retry_count,
            'is_dependent' => $this->is_dependent,
            'status' => $this->status,
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
        ]);
        
        $query->andFilterWhere(['like', 'event_name', $this->event_name])
            ->andFilterWhere(['like', 'event_type', $this->event_type])
            ->andFilterWhere(['like', 'event_status', $this->event_status])
            ->andFilterWhere(['like', 'event_details', $this->event_details])
            ->andFilterWhere(['like', 'execution_time', $this->execution_time])
            ->andFilterWhere(['like', 'marketplace', $this->marketplace])
            ->andFilterWhere(['like', 'marketplace_id', $this->marketplace_id])
            ->andFilterWhere(['like', 'note', $this->note]);

        list($start_date, $end_date) = explode(' - ', $this->filter_date);

        $query->andFilterWhere(['between', 'event_date', $start_date, $end_date]);

        $query->orderBy(['updated_at' => SORT_DESC]);

        return $dataProvider;
    }
}
