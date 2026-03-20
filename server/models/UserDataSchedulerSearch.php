<?php

namespace app\models;

use yii\base\Model;
use yii\data\ActiveDataProvider;
use app\models\UserDataScheduler;

/**
 * UserDataSchedulerSearch represents the model behind the search form of `app\models\UserDataScheduler`.
 */
class UserDataSchedulerSearch extends UserDataScheduler
{
    protected $search;

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['id', 'previous_days', 'update_daily_days', 'daily_frequency', 'is_dependent', 'status', 'created_at', 'updated_at'], 'integer'],
            [['event_process_type', 'event_type', 'event_name', 'event_label', 'previous_status', 'update_daily_status', 'frequency_status', 'daily_frequency_slots', 'sync_process', 'marketplace', 'marketplace_id'], 'safe'],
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

    public function setParam($search = null)
    {
        $this->search = $search;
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
        $query = UserDataScheduler::find();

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
            'previous_days' => $this->previous_days,
            'update_daily_days' => $this->update_daily_days,
            'daily_frequency' => $this->daily_frequency,
            'is_dependent' => $this->is_dependent,
            'status' => $this->status,
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
        ]);

        $query->andFilterWhere(['like', 'event_process_type', $this->event_process_type])
            ->andFilterWhere(['like', 'event_type', $this->event_type])
            ->andFilterWhere(['like', 'event_name', $this->event_name])
            ->andFilterWhere(['like', 'event_label', $this->event_label])
            ->andFilterWhere(['like', 'previous_status', $this->previous_status])
            ->andFilterWhere(['like', 'update_daily_status', $this->update_daily_status])
            ->andFilterWhere(['like', 'frequency_status', $this->frequency_status])
            ->andFilterWhere(['like', 'daily_frequency_slots', $this->daily_frequency_slots])
            ->andFilterWhere(['like', 'sync_process', $this->sync_process])
            ->andFilterWhere(['like', 'marketplace', $this->marketplace])
            ->andFilterWhere(['like', 'marketplace_id', $this->marketplace_id]);

        if(!empty($this->search)) {
            $query->andFilterWhere(['or',
                ['like', 'event_label', $this->search],
                ['like', 'event_type', $this->search],
                ['like', 'event_name', $this->search]
            ]);
        }

        return $dataProvider;
    }
}
