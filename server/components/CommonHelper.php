<?php


namespace app\components;

use app\components\response\ApiResponse;
use gftp\FtpComponent;
use gftp\FtpException;
use phpseclib3\Net\SFTP;
use yii\base\InvalidConfigException;
use yii\helpers\Json;

class CommonHelper
{
    public static function getPaginationData($dataProvider)
    {

        return [
            'totalCount' => $dataProvider->getTotalCount(),
            'page' => $dataProvider->pagination->page + 1,
            'page_size' => $dataProvider->pagination->pageSize,
            'page_count' => $dataProvider->pagination->pageCount,
        ];
    }

    public static function generateReferralCode($userId)
    {
        $stringHelper = new StringHelper();
        $number = str_pad($userId, 2, '0', STR_PAD_LEFT);
        $code = 'AA' . $number . $stringHelper->generateString(4);
        return strtoupper($code);
    }

    public function base64_to_image($base64_string, $imagePath)
    {

        $data = explode(',', $base64_string);
        $ext = "";
        switch ($data[0]) {
            case "data:image/png;base64";
                $ext = "png";
                break;
            case "data:image/jpg;base64";
                $ext = "jpg";
                break;
            case "data:image/jpeg;base64";
                $ext = "jpg";
                break;
            case "data:image/gif;base64";
                $ext = "gif";
                break;
        }

        $milli = round(microtime(true) * 1000);
        $fileName = $milli . "." . $ext;

        $output_file = $imagePath . $fileName;

        file_put_contents($output_file, base64_decode($data[1]));

        return $fileName;

    }

    /*
    * get Import file path
    */
    public function getImportFilePath($folderName)
    {
        return \Yii::getAlias('@webroot') . '/uploads/' . $folderName . '/';
    }

    /*
    * get Import file path
    */
    public function getRealFilePath($folderName)
    {
        return '/uploads/' . $folderName . '/';
    }

    public function checkFtpConnection($connection)
    {
        try {
            $protocol = isset($connection['ftp_protocol']) ? $connection['ftp_protocol'] : 'ftp';
            $port = ($protocol == 'ftp') ? 21 : 22;
            $config = ['driverOptions' => [
                'class' => \gftp\FtpProtocol::valueOf($protocol)->driver,
                'user' => isset($connection['ftp_user']) ? $connection['ftp_user'] : null,
                'pass' => isset($connection['ftp_password']) ? $connection['ftp_password'] : null,
                'host' => isset($connection['ftp_host']) ? $connection['ftp_host'] : null,
                'port' => $port,
                'timeout' => 240
            ]];
            $ftp = new FtpComponent($config);

            $ftp->connect();
            return true;

        } catch (FtpException $e) {
            return false;
        } catch (InvalidConfigException $e) {
            return false;

        } catch (\Exception $e) {
            return false;
        }

    }

    public function customPagination($params, $totalCount)
    {
        // number of rows to show per page
        if (isset($params['per-page']) && is_numeric($params['per-page'])) {
            $perPage = $params['per-page'];
        } else {
            $perPage = 20;
        }
        // find out total pages
        $totalpages = ceil($totalCount / $perPage);

        // get the current page or set a default
        if (isset($params['page']) && is_numeric($params['page'])) {
            $currentpage = (int)$params['page'];
            if ($currentpage <= 0 || $currentpage > $totalpages) {
                return [];
            }
        } else {
            $currentpage = 1;  // default page number
        }

        // if current page is greater than total pages
        if ($currentpage > $totalpages) {
            // set current page to last page
            $currentpage = $totalpages;
        }
        // if current page is less than first page
        if ($currentpage < 1) {
            // set current page to first page
            $currentpage = 1;
        }

        // the offset of the list, based on current page
        $offset = ($currentpage - 1) * $perPage;

        return ['totalCount' => $totalCount, 'offset' => $offset, 'totalPages' => $totalpages, 'currentPage' => $currentpage, 'limit' => $perPage];
    }

    /**
     * Remove empty values ​​in multidimensional arrays
     * @author
     * @return mixed
     * @param $arr target array
     * @param array $values ​​The value to be removed is removed by default'',null,false,0,'0',[]
     */
    public function filter_array($arr, $values = ['', null, false, 0, '0',[]]) {
        foreach ($arr as $k => $v) {
            if (is_array($v) && count($v)>0) {
                $arr[$k] = self::filter_array($v, $values);
            }
            foreach ($values as $value) {
                if ($v === $value) {
                    unset($arr[$k]);
                    break;
                }
            }
        }
        return $arr;
    }

    public function calculateExcludeVat($price, $vat)
    {
        $priceVatAmount = 0;
        $priceVatAmountTemp = 0;
        if($price && $vat) {
            $vatExclude = 1 + ($vat/100);
            $priceVatAmountTemp = $price - $price / (1 + $vat / 100);
            $priceVatAmount = sprintf('%.02F', $priceVatAmountTemp);
        }
        return abs($priceVatAmountTemp);
    }

    public function calculateExcludeVatAmount($price, $vat)
    {
        $priceVatAmount = $priceAmount = 0;
        $priceAmount = 0;
        if($price && $vat) {
            $vatExclude = 1 + ($vat/100);
            $priceVatAmountTemp = $price - $price / (1 + $vat / 100);
            $priceVatAmount = sprintf('%.02F', $priceVatAmountTemp);
            $priceAmount = ($price - $priceVatAmountTemp);
        }
        return abs($priceAmount);
    }

    public function calculateAddVat($price, $vat)
    {
        $priceVatAmount = 0;
        $priceVatAmountTemp = 0;
        if($price && $vat) {
            $priceVatAmountTemp = $price * (1 + $vat / 100);
            $priceVatAmountTemp = $priceVatAmountTemp - $price;
            $priceVatAmount = sprintf('%.02F', $priceVatAmountTemp);
        }
        return abs($priceVatAmountTemp);
    }

    public function generateNumericOTP($n)
    {
        $generator = "1357902468";
        $result = "";
        for ($i = 1; $i <= $n; $i++) {
            $result .= substr($generator, (rand()%(strlen($generator))), 1);
        }
        return $result;
    }

    public static function getCustomPaginationData($totalCount, $page = 1, $perPage = 10)
    {
        $pageCount = ceil($totalCount / $perPage);
        $pageCount = ($pageCount > 0) ? $pageCount : 1;
        return [
            'totalCount' => (int)$totalCount,
            'page' => (int)$page,
            'page_size' => (int)$perPage,
            'page_count' => $pageCount,
        ];
    }

    public function getCacheData($cacheReqKey, $cacheResKey, $params)
    {
        $cacheParams = \Yii::$app->cache->get($cacheReqKey);
        $cacheResData = \Yii::$app->cache->get($cacheResKey);
        $checkParam = [];
        if(!empty($cacheParams)) {
            $checkParam = array_diff_assoc($params, $cacheParams);
            if(!empty($checkParam)) {
                $checkParam = $params;
            }
        } else if(empty($cacheParams)) {
            $checkParam = $params;
        }
        return ['check_param' => $checkParam, 'cache_res_data' => $cacheResData];
    }

    public function setCacheData($cacheReqKey, $cacheResKey, $params, $cacheResData, $duration)
    {
        \Yii::$app->cache->set($cacheReqKey, $params, $duration);
        \Yii::$app->cache->set($cacheResKey, $cacheResData, $duration);
    }
}