<?php


namespace app\components;


use yii\base\Component;

class CustomArrayHelper extends Component
{
    /**
     * Convert CSV array into Associate array
     * @param $orderFile
     * @return array
     */
    public function convertAssociateArray($reportData, $mfn = false)
    {

        $associateArray = $fields = [];
        $i = 0;
        if ($mfn) {
            $reportData = str_getcsv($reportData, "\n");
        } else {
            $reportData = str_getcsv($reportData, PHP_EOL);
        }

        $convertData = [];
        foreach ($reportData as $line) {
            $data = (str_replace(['"', '='], '', array_map('trim', str_getcsv($line, "\t"))));
            $convertData[] = $data;
        }
        foreach ($convertData as $row) {
            if (empty($fields)) {
                $fields = array_map('trim', $row);
                continue;
            }
            foreach ($row as $k => $value) {
                $associateArray[$i][preg_replace('/[\x00-\x1F\x80-\xFF]/', '', $fields[$k])] = ($value && ($value != 'N/A')) ? trim(utf8_decode($value)) : null;
            }
            $i++;
        }

        return $associateArray;
    }


    public function convertAssociateDataArray($reportData)
    {
        $associateArray = $fields = [];
        $i = 0;
        foreach ($reportData as $row) {
            if (empty($fields)) {
                $fields = $row;
                continue;
            }
            foreach ($row as $k => $value) {
                if (isset($fields[$k])) {
                    $associateArray[$i][$fields[$k]] = (trim($value) && (trim($value) != 'N/A')) ? trim(utf8_decode($value)) : null;
                }
            }
            $i++;
        }

        return $associateArray;
    }

    public function convertTransactionAssociateArray($reportData)
    {
        $associateArray = $fields = [];
        $i = 0;
        foreach ($reportData as $j => $row) {
            if ($j < 8) {
                continue;
            }
            if (empty($fields)) {
                $fields = $row;
                continue;
            }
            foreach ($row as $k => $value) {
                if (isset($fields[$k])) {
                    $associateArray[$i][$fields[$k]] = ($value && ($value != 'N/A')) ? trim(utf8_decode($value)) : null;
                }
            }
            $i++;
        }
        return $associateArray;
    }

    /** Convert comma separated CSV array into Associate array
     * @param $reportData
     * @return array
     */
    public function convertCommaStringAssociateArray($reportData)
    {

        $associateArray = $fields = [];
        $i = 0;
        $reportData = str_getcsv($reportData, "\n");
        $convertData = [];
        foreach ($reportData as $line) {

            if (strpos($line, "\t") > 0) {
                $data = (str_replace(['"', '='], '', array_map('trim', str_getcsv($line, "\t"))));
            } else {
                $data = (str_replace(['"', '='], '', array_map('trim', str_getcsv($line, ","))));
            }
            $convertData[] = $data;

        }
        foreach ($convertData as $row) {
            if (empty($fields)) {
                $fields = array_map('trim', $row);
                continue;
            }
            foreach ($row as $k => $value) {
                $associateArray[$i][preg_replace('/[^A-Za-z0-9 _\-\+\(\)\&]/', '', $fields[$k])] = ($value && ($value != 'N/A')) ? trim(utf8_decode($value)) : null;
            }
            $i++;
        }
        return $associateArray;
    }

    public static function array_key_replace($item, $replace_with, array $array)
    {
        $updated_array = [];
        foreach ($array as $key => $value) {
            if (!is_array($value) && $key == $item) {
                $updated_array = array_merge($updated_array, [$replace_with => $value]);
                continue;
            }
            $updated_array = array_merge($updated_array, [$key => $value]);
        }


        return $updated_array;
    }

    public static function change_key($Find, $Replace, $Array)
    {

        if (is_array($Array)) {
            foreach ($Array as $Key => $Val) {
                if (is_array($Array[$Key])) {
                    $Array[$Key] = self::change_key($Array[$Key], $Find, $Replace);
                } else {
                    if ($Key === $Find) {
                        $Array[$Key] = $Replace;
                    }
                }
            }
        }
        return $Array;
    }

    public function convertCogsAssociateArray($reportData)
    {
        $associateArray = $fields = [];
        $i = 0;
        foreach ($reportData as $row) {
            if (empty($fields)) {
                $fields = $row;
                continue;
            }
            foreach ($row as $k => $value) {
                if (isset($fields[$k])) {
                    $associateArray[$i][$fields[$k]] = ($value && ($value != 'N/A')) ? $value : null;
                }
            }
            $i++;
        }

        return $associateArray;
    }

    public function getNumberRange($start = 0, $end = 1500, $step = 1000)
    {

        $rangeDataFormat = [];
        $rangeData = range($start, $end, $step);

        foreach ($rangeData as $key => $range) {
            $minRange = $start;
            if ($key == 0) {
                $maxRange = $start+$step;
                $minRange = $start+1;
            } else {
                $maxRange = $step + $range;
            }

            if ($end >= $maxRange) {
                $rangeDataFormat[] = ['minRange' => $minRange, 'maxRange' => $maxRange];
            }
            $start = $maxRange + 1;

        }
        return $rangeDataFormat;

    }
}