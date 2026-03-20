<?php
namespace app\components;

use app\models\User;
use Yii;
use sizeg\jwt\Jwt;
use yii\base\Component;

/**
 * Class JwtService
 * @package app\components
 * @author <GAMITG>
 */
class JwtService extends Component
{

    public $logHelperObj;
    public function __construct($id, $module, $config = [])
    {
        $this->logHelperObj = (new LogHelper());
        parent::__construct($id, $module, $config);
    }

    private $signer = 'HS256';

    /**
     * extra seconds
     * @var int
     */
    public $expirationSeconds = 3600*24;

    protected $claimName = 'uid';

    /**
     * Generate JWT Token
     * @param $uId
     * @return bool|string
     */
    public function generateToken($uId)
    {
        try {
            /** @var Jwt $jwt */
            $jwt = Yii::$app->jwt;
            $signer = $jwt->getSigner($this->signer);
            $key = $jwt->getKey();
            $time = time();

            $token = $jwt->getBuilder()
                ->issuedBy(JWT_ISSUER)// Configures the issuer (iss claim)
                ->permittedFor(JWT_AUDIENCE)// Configures the audience (aud claim)
                ->identifiedBy(JWT_ID, true)// Configures the id (jti claim), replicating as a header item
                ->issuedAt($time)// Configures the time that the token was issue (iat claim)
                ->expiresAt($time + $this->expirationSeconds)// Configures the expiration time of the token (exp claim)
                ->withClaim($this->claimName, $uId)// Configures a new claim, called "uid"
                ->getToken($signer, $key); // Retrieves the generated token

            return (string)$token;
        } catch (\Exception $e) {
            $this->logHelperObj->adminSystemLog(null, 'Generate JWT Token', "Error", $e->getCode(),$e);
            return false;
        }
    }

    /**
     * Get logged user data
     * @return User|\yii\web\IdentityInterface|mixed
     */
    public function getUserData()
    {
        $userIdentity = $this->getUserIdentityByToken();
        return ($userIdentity) ? User::findIdentityByAccessToken($userIdentity) : [];
    }

    /**
     * Get user identity by auth token
     * @return bool|\Lcobucci\JWT\Token|null
     */
    public function getUserIdentityByToken()
    {
        try {
            $authToken = Yii::$app->request->getHeaders()->get('authorization');
            $authToken = str_replace('Bearer ', '', $authToken);
            /** @var Jwt $jwt */
            $jwt = Yii::$app->jwt;
            return ($authToken) ? $jwt->loadToken($authToken) : false;
        } catch (\Exception $e) {
            $this->logHelperObj->adminSystemLog(null, 'Get User Identity by Token', "Error", $e->getCode(),$e);
            return false;
        } catch (\Throwable $e) {
            $this->logHelperObj->adminSystemLog(null, 'Get User Identity by Token of Throwable exception', "Error", $e->getCode(),$e);
            return false;
        }
    }
}