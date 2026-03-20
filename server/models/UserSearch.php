<?php

namespace app\models;

use yii\base\Model;
use yii\data\ActiveDataProvider;
use app\models\User;

/**
 * UserSearch represents the model behind the search form of `app\models\User`.
 */
class UserSearch extends User
{
    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['id', 'rds_credential_id', 'server_credential_id', 'user_type', 'status', 'pending_reports', 'user_status', 'created_at', 'updated_at', 'deleted_at', 'deleted_by'], 'integer'],
            [['name', 'seller_name', 'email', 'password', 'photo', 'db_name', 'contact_no'], 'safe'],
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
        $query = User::find();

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

        if(!empty($this->user_type) && $this->user_type == User::ROLE_ORGANIZATION) {
            $query->where(['user_type' => User::ROLE_ORGANIZATION]);
        }else {
            $query->where(['IN', 'user_type', [User::ROLE_USER, User::ROLE_SELLER]]);
        }

        // grid filtering conditions
        $query->andFilterWhere([
            'id' => $this->id,
            'rds_credential_id' => $this->rds_credential_id,
            'server_credential_id' => $this->server_credential_id,
            'user_type' => $this->user_type,
            'status' => $this->status,
            'pending_reports' => $this->pending_reports,
            'user_status' => $this->user_status,
            'created_at' => $this->created_at,
            'updated_at' => $this->updated_at,
            'deleted_at' => $this->deleted_at,
            'deleted_by' => $this->deleted_by,
        ]);

        $query->andFilterWhere(['like', 'name', $this->name])
            ->andFilterWhere(['like', 'seller_name', $this->seller_name])
            ->andFilterWhere(['like', 'email', $this->email])
            ->andFilterWhere(['like', 'password', $this->password])
            ->andFilterWhere(['like', 'photo', $this->photo])
            ->andFilterWhere(['like', 'db_name', $this->db_name])
            ->andFilterWhere(['like', 'contact_no', $this->contact_no]);

        if(!empty($params['UserSearch']['search'])) {
            $query->andFilterWhere([
                'OR',
                ['like', 'name', trim($params['UserSearch']['search'])],
                ['like', 'email', trim($params['UserSearch']['search'])],
            ]);
        }

        if(!empty($params['UserSearch']['parent'])) {
            $query->andWhere(['parent' => $params['UserSearch']['parent']]);
        }

        $query->andWhere(['deleted_at' => null]);

        $query->orderBy(['id' => SORT_DESC]);

        return $dataProvider;
    }
}
