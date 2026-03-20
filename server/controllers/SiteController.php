<?php

namespace app\controllers;

use app\components\ConsoleRunner;
use app\components\DateHelper;
use app\components\DbHelper;
use app\components\LogHelper;
use app\models\User;
use app\models\UserTimezone;
use Yii;
use yii\filters\AccessControl;
use yii\web\Controller;
use yii\web\Response;
use yii\filters\VerbFilter;
use app\models\LoginForm;
use app\models\ContactForm;

class SiteController extends Controller
{
    public $consoleRunner, $dbHelperObj, $logHelperObj, $dateHelperObj;

    public function __construct($id, $module, $config = [])
    {
        $this->consoleRunner = (new ConsoleRunner(['file' => '@app/yii']));
        $this->dbHelperObj = (new DbHelper());
        $this->logHelperObj = (new LogHelper());
        $this->dateHelperObj = (new DateHelper());
        parent::__construct($id, $module, $config);
    }

    /**
     * {@inheritdoc}
     */
    public function behaviors()
    {
        return [
            'access' => [
                'class' => AccessControl::class,
                'only' => ['logout'],
                'rules' => [
                    [
                        'actions' => ['logout'],
                        'allow' => true,
                        'roles' => ['@'],
                    ],
                ],
            ],
            'verbs' => [
                'class' => VerbFilter::class,
                'actions' => [
                    'logout' => ['post'],
                ],
            ],
        ];
    }

    /**
     * {@inheritdoc}
     */
    public function actions()
    {
        return [
            'error' => [
                'class' => 'yii\web\ErrorAction',
            ],
            'captcha' => [
                'class' => 'yii\captcha\CaptchaAction',
                'fixedVerifyCode' => YII_ENV_TEST ? 'testme' : null,
            ],
        ];
    }

    /**
     * Displays API information.
     *
     * @return array
     */
    public function actionIndex()
    {
        Yii::$app->response->format = \yii\web\Response::FORMAT_JSON;
        return [
            'name' => 'ESF PPC Tool API',
            'version' => '1.0',
            'status' => 'running',
            'message' => 'This is a REST API. Please use API endpoints to interact with the system.',
            'endpoints' => [
                'login' => 'POST /api/v1/login',
                'signup' => 'POST /api/v1/sign-up',
                'countries' => 'GET /api/v1/countries',
            ],
            'documentation' => 'All API endpoints require JWT authentication except login, sign-up, and subscription plans.',
        ];
    }

    /**
     * Login action.
     *
     * @return Response|string
     */
    public function actionLogin()
    {
        if (!Yii::$app->user->isGuest) {
            return $this->goHome();
        }

        $model = new LoginForm();
        if ($model->load(Yii::$app->request->post()) && $model->login()) {
            return $this->goBack();
        }

        $model->password = '';
        return $this->render('login', [
            'model' => $model,
        ]);
    }

    /**
     * Logout action.
     *
     * @return Response
     */
    public function actionLogout()
    {
        Yii::$app->user->logout();

        return $this->goHome();
    }

    public function actionCreateReportLogs($id = null)
    {
        $userData = User::getUserData($id);
        foreach ($userData as $user) {
            try {
                $userId = $user['id'];
                $userMarketplaces = UserTimezone::find()->andWhere(['user_id' => $userId])->asArray()->all();
                if(!empty($userMarketplaces)) {
                    foreach ($userMarketplaces as $userMarketplace) {
                        $currentDate = date('Y-m-d');
                        $marketplaceId = $userMarketplace['marketplace_id'];
                        $timezone = $userMarketplace['time_zone'];
                        $dateTime = $this->dateHelperObj->convertTimeZone($currentDate, $timezone);
                        $time = date('H:i', strtotime($dateTime));
                        if($time >= INSERT_REPORT_START_TIME && $time <= INSERT_REPORT_END_TIME) {
                            $this->consoleRunner->run("report/log/update-user-schedule-status {$userId} {$marketplaceId}");
                            sleep(10);
                            $this->consoleRunner->run("report/log/create-report-log {$userId} {$marketplaceId}");
                            sleep(1);
                            $this->consoleRunner->run("advertising/log/insert-log {$userId} {$marketplaceId}");
                        }
                        sleep(2);
                    }
                }
                $this->consoleRunner->run("report/log/create-current-day-report-logs {$userId}");
                $this->consoleRunner->run("advertising/log/insert-current-day-report-logs {$userId}");

                sleep(5);
            } catch (\Exception $e) {

            }
        }

    }

    public function actionProcessReportLogs($id = null)
    {
        $userData = User::find()->andFilterWhere(['id' => $id])
            ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
            ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
            ->andWhere(['status' => User::ACTIVE_STATUS])
            ->andWhere(['deleted_at' => null])
            ->all();

        foreach ($userData as $user) {
            $userId = $user['id'];
            $this->consoleRunner->run("report/log/process-log {$userId}");
            sleep(30);
        }

    }

    public function actionCreateAdvertisingLogs($id = null)
    {
        $userData = User::find()->andFilterWhere(['id' => $id])
            ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
            ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
            ->andWhere(['status' => User::ACTIVE_STATUS])
            ->andWhere(['deleted_at' => null])
            ->all();

        foreach ($userData as $user) {
            $userId = $user['id'];
            //$this->consoleRunner->run("advertising/log/insert-log {$userId}");
            sleep(30);
        }

    }

    public function actionAdvertisingProcessLogs($id = null)
    {
        $userData = User::find()->andFilterWhere(['id' => $id])
            ->andWhere(['AND', ['IS NOT', 'db_name', null], ['<>', 'db_name', '']])
            ->andWhere(['<>', 'user_type', User::ROLE_SUPER_ADMIN])
            ->andWhere(['status' => User::ACTIVE_STATUS])
            ->andWhere(['deleted_at' => null])
            ->all();

        foreach ($userData as $user) {
            $userId = $user['id'];
            //$this->consoleRunner->run("advertising/log/process-log {$userId}");
            sleep(30);
        }

    }

    public function actionSyncTargetingData($id = null)
    {
        $userData = User::getUserData($id);
        foreach ($userData as $user) {
            $userId = $user['id'];
            $this->consoleRunner->run("targeting/targeting/sync-keyword-data {$userId}");
            sleep(2);
            $this->consoleRunner->run("targeting/targeting/sync-search-term-data {$userId}");
            sleep(10);
        }

    }
}
