<?php


namespace app\components;
use app\models\User;
use Yii;

use yii\base\Component;

class GetData extends Component
{
    public function isSuperAdmin()
    {
        if((!\Yii::$app->user->isGuest) && (Yii::$app->user->identity->user_type == User::ROLE_SUPER_ADMIN)) {
            return true;
        }
        return false;
    }

    public function isVAUser()
    {
        if((!\Yii::$app->user->isGuest) && (Yii::$app->user->identity->user_type == User::ROLE_VA)) {
            return true;
        }
        return false;
    }

    /**
     * @param $time (datetime)
     * @return string
     */
    public static function humanTiming ($time)
    {
        $time = time() - $time; // to get the time since that moment
        $time = ($time < 1) ? 1 : $time;
        $tokens = array (
            31536000 => 'year',
            2592000 => 'month',
            604800 => 'week',
            86400 => 'day',
            3600 => 'hour',
            60 => 'minute',
            1 => 'second'
        );

        foreach ($tokens as $unit => $text) {
            if ($time < $unit) continue;
            $numberOfUnits = floor($time / $unit);
            return $numberOfUnits.' '.$text.(($numberOfUnits > 1) ? 's' : '').' ago';
        }
    }

    public function exportCsv($fileName, $assocDataArray, $type=null)
    {
        if($type) {
            $expo = 'application/vnd.ms-excel';
        } else {
            $expo = 'text/csv';
        }

        ob_clean();
        header('Pragma: public');
        header('Expires: 0');
        header('Cache-Control: must-revalidate, post-check=0, pre-check=0');
        header('Cache-Control: private', false);
        header('Content-Type: '.$expo);
        header('Content-Disposition: attachment;filename=' . $fileName);
        if(isset($assocDataArray['0'])) {
            $fp = fopen('php://output', 'w');
            unset($assocDataArray['0']['cd_id']);
            fputcsv($fp, array_keys($assocDataArray['0']));
            foreach($assocDataArray AS $values) {
                unset($values['cd_id']);
                fputcsv($fp, $values);
            }
            fclose($fp);
        }
        ob_flush();
        exit();
    }

    /**
     * check VA user has access or not
     * @param $allowAccess
     * @return bool
     */
    public function checkVaMenuAccess($allowAccess) {
        $toSwitchId = Yii::$app->session->get('user.idbeforeswitch');
        $toSwitchType = Yii::$app->session->get('user.typebeforeswitch');

        if (!Yii::$app->user->isGuest && $toSwitchType == 3) {
            $userData = User::findOne(['u_id' => $toSwitchId]);
            $eRoles = $userData->u_permission;
            $assigned = explode(', ', $eRoles);
            return !!array_intersect($allowAccess, $assigned);
        }
        return true;
    }

    public static  function Encryptor($action, $string) {
        $output = false;

        $encrypt_method = "AES-256-CBC";
        //pls set your unique hashing key
        $secret_key = 'f}7w}o}X~x/{"2{G8-5e';
        $secret_iv  = '}wbpMCyQ@!:tpp2Cty{2';

        // hash
        $key = hash('sha256', $secret_key);

        // iv - encrypt method AES-256-CBC expects 16 bytes - else you will get a warning
        $iv = substr(hash('sha256', $secret_iv), 0, 16);

        //do the encyption given text/string/number
        if( $action == 'encrypt' ) {
            $output = openssl_encrypt($string, $encrypt_method, $key, 0, $iv);
            $output = base64_encode($output);
        }
        else if( $action == 'decrypt' ){
            //decrypt the given text/string/number
            $output = openssl_decrypt(base64_decode($string), $encrypt_method, $key, 0, $iv);
        }

        return $output;
    }

}