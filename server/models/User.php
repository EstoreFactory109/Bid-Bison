<?php

namespace app\models;

use app\components\cashier\Billable;
use app\components\DbHelper;
use Yii;

/**
 * This is the model class for table "users".
 *
 * @property int $id
 * @property int|null $rds_credential_id
 * @property int|null $server_credential_id
 * @property string $name
 * @property string|null $seller_name
 * @property string|null $company_name
 * @property int $user_type
 * @property string $email
 * @property string $password
 * @property string|null $db_name
 * @property string|null $contact_no
 * @property string|null $address
 * @property int|null $status
 * @property int|null $pending_reports
 * @property int|null $user_status for python code use
 * @property int|null $created_at
 * @property int|null $updated_at
 * @property int|null $deleted_at
 * @property int|null $deleted_by
 * @property string|null $stripe_id
 * @property string|null $stripe_status
 * @property string|null $photo
 * @property string|null $first_name
 * @property string|null $last_name
 * @property string|null $country
 * @property string|null $state
 * @property string|null $city
 * @property string|null $zip_code
 * @property string|null $default_marketplace
 * @property string|null $country_code
 * @property int|null $parent
 * @property int|null $verification_code
 * @property int|null $email_verify
 * @property string|null $campaign_filter
 *
 * @property RdsCredentials $rdsCredential
 * @property ServerCredentials $serverCredential
 */
class User extends \yii\db\ActiveRecord implements \yii\web\IdentityInterface
{
    use ModelBehavior, Billable;

    public  $auth_key, $confirm_password,  $current_pass, $user_photo,$login_source;

    const ROLE_SUPER_ADMIN = 1;
    const ROLE_USER = 2;
    const ROLE_SELLER = 3;
    const ROLE_ORGANIZATION = 4;
    const INACTIVE_STATUS = 0;
    const ACTIVE_STATUS = 1;
    const TRIAL_STATUS = 2;
    const CANCELLED_STATUS = 3;

    /**
     * {@inheritdoc}
     */
    public static function tableName()
    {
        return 'users';
    }

    /**
     * {@inheritdoc}
     */
    public function rules()
    {
        return [
            [['rds_credential_id', 'server_credential_id', 'user_type', 'status', 'pending_reports', 'user_status', 'created_at', 'updated_at', 'deleted_at', 'deleted_by', 'parent', 'verification_code', 'email_verify', 'migration_status'], 'integer'],
            [['name', 'user_type', 'email'], 'required'],
            [['email'], 'email'],
            [['password', 'confirm_password', 'seller_name'], 'required', 'on' => 'create', 'message' => ''],
            ['confirm_password', 'compare', 'compareAttribute' => 'password', 'message' => "Confirm Password does not match with Password"],
            ['password', 'string', 'min' => 8],
            [['current_pass', 'password', 'confirm_password'], 'required', 'on' => 'changePwd'],
            [['current_pass'], 'findPasswords', 'on' => 'changePwd'],
            [['user_photo'], 'file', 'extensions' => 'jpg, gif, png, jpeg'],
            [['name', 'seller_name', 'email', 'password', 'db_name', 'address', 'company_name', 'photo', 'first_name', 'last_name', 'stripe_id', 'stripe_status'], 'string', 'max' => 255],
            [['contact_no', 'country', 'state', 'city', 'zip_code'], 'string', 'max' => 50],
            [['default_marketplace'], 'string', 'max' => 25],
            [['campaign_filter', 'country_code'], 'safe'],
            [['rds_credential_id'], 'exist', 'skipOnError' => true, 'targetClass' => RdsCredentials::className(), 'targetAttribute' => ['rds_credential_id' => 'id']],
            [['server_credential_id'], 'exist', 'skipOnError' => true, 'targetClass' => ServerCredentials::className(), 'targetAttribute' => ['server_credential_id' => 'id']],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function attributeLabels()
    {
        return [
            'id' => 'ID',
            'rds_credential_id' => 'Rds Credential ID',
            'server_credential_id' => 'Server Credential ID',
            'name' => 'Name',
            'seller_name' => 'Seller Name',
            'user_type' => 'User Type',
            'email' => 'Email',
            'password' => 'Password',
            'photo' => 'Photo',
            'db_name' => 'Db Name',
            'contact_no' => 'Contact No',
            'status' => 'Status',
            'pending_reports' => 'Pending Reports',
            'user_status' => 'User Status',
            'created_at' => 'Created At',
            'updated_at' => 'Updated At',
            'deleted_at' => 'Deleted At',
            'deleted_by' => 'Deleted By',
            'stripe_id' => 'Stripe ID',
            'stripe_status' => 'Stripe Status',
            'photo' => 'Photo',
            'first_name' => 'First Name',
            'last_name' => 'Last Name',
            'country' => 'Country',
            'state' => 'State',
            'city' => 'City',
            'zip_code' => 'Zip Code',
            'default_marketplace' => 'Default Marketplace',
            'country_code' => 'Country Code',
            'parent' => 'Parent',
            'verification_code' => 'Verification Code',
            'email_verify' => 'Email Verify',
            'campaign_filter' => 'Campaign Filter',
        ];
    }

    /**
     * Gets query for [[RdsCredential]].
     *
     * @return \yii\db\ActiveQuery
     */
    public function getRdsCredential()
    {
        return $this->hasOne(RdsCredentials::className(), ['id' => 'rds_credential_id']);
    }

    /**
     * Gets query for [[ServerCredential]].
     *
     * @return \yii\db\ActiveQuery
     */
    public function getServerCredential()
    {
        return $this->hasOne(ServerCredentials::className(), ['id' => 'server_credential_id']);
    }

    /**
     * @inheritdoc
     */
    public static function findIdentity($id)
    {
        return static::findOne($id);
    }


    /**
     * {@inheritdoc}
     * @param \Lcobucci\JWT\Token $token
     * @param null $type
     * @return User|\yii\web\IdentityInterface|null
     */
    public static function findIdentityByAccessToken($token, $type = null)
    {
        return static::findOne(['id' => (string) $token->getClaim('uid')]);
    }
    /**
     * Finds user by username
     *
     * @param  string      $username
     * @return static|null
     */
    public static function findByUsername($username)
    {
        return static::findOne(['email' => $username, 'deleted_at' => null]);
    }

    /**
     * Finds user by password reset token
     *
     * @param  string      $token password reset token
     * @return static|null
     */
    public static function findByPasswordResetToken($token)
    {
        $expire = \Yii::$app->params['user.passwordResetTokenExpire'];
        $parts = explode('_', $token);
        $timestamp = (int) end($parts);
        if ($timestamp + $expire < time()) {
            // token expired
            return null;
        }

        return static::findOne([
            'password_reset_token' => $token
        ]);
    }

    /**
     * @inheritdoc
     */
    public function getId()
    {
        return (string) $this->getPrimaryKey();
    }

    /**
     * @inheritdoc
     */
    public function getAuthKey()
    {
        return $this->auth_key;
    }

    /**
     * @inheritdoc
     */
    public function validateAuthKey($authKey)
    {
        return $this->getAuthKey() === $authKey;
    }

    /**
     * Validates password
     *
     * @param  string  $password password to validate
     * @return boolean if password provided is valid for current user
     */
    public function validatePassword($password)
    {
        return $this->password === md5($password);
    }

    /**
     * Generates password hash from password and sets it to the model
     *
     * @param string $password
     */
    public function setPassword($password)
    {
        $this->password = md5($password);
    }

    /**
     * Generates "remember me" authentication key
     * @throws \yii\base\Exception
     */
    public function generateAuthKey()
    {
        $this->auth_key = Yii::$app->security->generateRandomKey();
    }

    /**
     * Generates new password reset token
     * @throws \yii\base\Exception
     */
    public function generatePasswordResetToken()
    {
        $this->password_reset_token = Yii::$app->security->generateRandomString() . '_' . time();
    }

    /**
     * Removes password reset token
     */
    public function removePasswordResetToken()
    {
        $this->password_reset_token = null;
    }

    /**
     * Finds out if password reset token is valid
     *
     * @param string $token password reset token
     * @return boolean
     */
    public static function isPasswordResetTokenValid($token)
    {
        if (empty($token)) {
            return false;
        }

        $expire = Yii::$app->params['user.passwordResetTokenExpire'];
        $parts = explode('_', $token);
        $timestamp = (int) end($parts);
        return $timestamp + $expire >= time();
    }

    /**
     * get user type
     * @param null $type
     * @return array|mixed
     */
    public static function getUserType($type = null)
    {
        $uType = [self::ROLE_SUPER_ADMIN => 'Super Admin', self::ROLE_USER => 'User',];

        if ($type) {
            $result = $uType[$type];
        } else {
            $result = $uType;
        }
        return $result;
    }

    public function findPasswords($attribute, $params)
    {
        $user = User::findOne(Yii::$app->user->id);
        if ($user->password != md5($this->current_pass))
            $this->addError($attribute, 'Current password is incorrect.');
    }
    public function getUserImage($user)
    {
        $dispImage = is_file(Yii::getAlias('@webroot') . '/uploads/user_images/' . $user->photo) ? true : false;

        if ($dispImage)
            //return Yii::getAlias('@web')."/uploads/user-images/".$user->photo;
            return "/uploads/user_images/" . $user->photo;
        else
            return null;
    }

    public function getUserCredentials($id)
    {
        $isUserCredential = 0;
        if (($model = User::findOne($id)) !== null) {
            if ($model->user_type == 2 && $model->migration_status == 1) {
                try {
                    $dbHelperObj = (new DbHelper());
                    $dbConnection = $dbHelperObj->getUserDBConnection($model);
                    $userCredential = $dbConnection->createCommand("SELECT * FROM user_credentials")->queryOne();
                    if (!empty($userCredential)) {
                        $isUserCredential = 1;
                    }
                } catch (\Exception $e) {
                    $isUserCredential = 0;
                }
            }
        }
        return $isUserCredential;
    }

    /*
    * get user image path
    */
    public function getUserImagePath()
    {
        return Yii::getAlias('@webroot') . '/uploads/user_images/';
    }

    /*
     * save product image
     * @return bool|string
     */
    public function saveUserImage()
    {
        if ($this->validate(['user_photo'])) {
            $newName = 'photo' . date('Y-m-d_H-i-s') . '.' . $this->user_photo->extension;
            $userImageDir = $this->getUserImagePath() . DIRECTORY_SEPARATOR;
            if (!is_dir($userImageDir)) {
                @mkdir($userImageDir);
                @chmod($userImageDir, 0777);
            }
            $returnResults = $this->user_photo->saveAs($userImageDir . $this->user_photo = $newName);

            if ($returnResults) {
                return $newName;
            }
        }
        return false;
    }

    /*
    * get user image url
    */
    public function getUserImageUrl($userId)
    {
        return ($this->photo) ? '/uploads/user_images/' . $userId . DIRECTORY_SEPARATOR . $this->photo : null;
    }

    /**
     * Get user data
     * @param null $id
     * @return array|\yii\db\ActiveRecord[]
     */
    public static function getUserData($id = null)
    {
        return User::find()->andFilterWhere(['id' => $id])
            ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
            ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
            ->andWhere(['status' => User::ACTIVE_STATUS])
            ->andWhere(['deleted_at' => null])
            ->all();
    }

    /**
     * Check if user has active Stripe subscription
     * @return bool
     */
    public function hasActiveStripeSubscription()
    {
        return in_array($this->stripe_status, ['active', 'trialing']);
    }

    /**
     * Check if user is in trial period
     * @return bool
     */
    public function isInTrial()
    {
        return $this->stripe_status === 'trialing';
    }

    /**
     * Check if user subscription is canceled
     * @return bool
     */
    public function isSubscriptionCanceled()
    {
        return $this->stripe_status === 'canceled';
    }

    /**
     * Get Stripe status display name
     * @return string
     */
    public function getStripeStatusDisplayName()
    {
        $statusMap = [
            'active' => 'Active',
            'trialing' => 'Trial',
            'canceled' => 'Canceled',
            'past_due' => 'Past Due',
            'unpaid' => 'Unpaid',
            'incomplete' => 'Incomplete',
            'incomplete_expired' => 'Trial Expired'
        ];

        return $statusMap[$this->stripe_status] ?? 'Unknown';
    }

    /**
     * Find user by Stripe customer ID
     * @param string $stripeCustomerId
     * @return User|null
     */
    public static function findByStripeCustomerId($stripeCustomerId)
    {
        return static::findOne(['stripe_id' => $stripeCustomerId, 'deleted_at' => null]);
    }

    /**
     * Find user by email (for webhook context)
     * @param string $email
     * @return User|null
     */
    public static function findByEmail($email)
    {
        return static::findOne(['email' => $email, 'deleted_at' => null]);
    }
}
