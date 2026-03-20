<?php
namespace app\components;

/**
 * Class JwtValidationData
 * @package app\components
 * @author <GAMITG>
 */
class JwtValidationData extends \sizeg\jwt\JwtValidationData
{
    /* @var string */
    private $issuer = JWT_ISSUER;

    /* @var string */
    private $audience = JWT_AUDIENCE;

    /* @var string */
    private $jwtId = JWT_ID;

    /**
     * @inheritdoc
     */
    public function init()
    {
        $this->validationData->setIssuer($this->issuer);
        $this->validationData->setAudience($this->audience);
        $this->validationData->setId($this->jwtId);

        parent::init();
    }
}