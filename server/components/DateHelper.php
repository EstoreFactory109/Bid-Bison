<?php


namespace app\components;


use yii\base\Component;

class DateHelper extends Component
{
    public static function getDateRangeByDays($startDate, $endDate, $numberOfDays)
    {
        $dateRangeList = [];
        $durationType = 'day';
        // $startDate = date("Y-m-d H:i:s", strtotime('-' . 15 . ' '.$durationType, time()));
        //$endDate = date('Y-m-d H:i:s');
        $interval = ($durationType == 'day') ? 'P'.$numberOfDays.'D' : 'P1M';
        $period = new \DatePeriod(
            new \DateTime($startDate),
            new \DateInterval($interval),
            new \DateTime($endDate)
        );
        $i = null;
        foreach ($period as $key => $value) {
            if ($i) {
                $sDateTemp = strtotime($i);
                $sDate = date('Y-m-d', strtotime('+1 day', $sDateTemp));
            } else {
                $sDate = $value->format('Y-m-d');
            }
            $sDateTime = strtotime($sDate);
            $eDate = date('Y-m-d', strtotime('+'.$numberOfDays.' '.$durationType, $sDateTime));
            $eDate = (strtotime($eDate) > time()) ? date('Y-m-d') : $eDate;
            $dateRangeList[] = ['startDate' =>$sDate.' 00:00:00' , 'endDate' =>$eDate.' 23:59:59'];
            $i = $eDate;
        }
        array_splice($dateRangeList, count($dateRangeList) - 6, 6);
        return $dateRangeList;
    }

    public static function getDateRange($startDate, $endDate)
    {
        $dateRangeList = [];
        $period = new \DatePeriod(
            new \DateTime($startDate),
            new \DateInterval('P1D'),
            new \DateTime($endDate . ' +1 day')
        );
        foreach ($period as $key => $value) {
            $dateRangeList[] = $value->format('Y-m-d');
        }

        return $dateRangeList;
    }
    public static function getDaysCount($startDate, $endData){

        $datetime1 = new \DateTime($startDate);

        $datetime2 = new \DateTime($endData);

        $difference = $datetime1->diff($datetime2);
        return  $difference->days;
    }

    public static function getMonthData($startDate, $endDate){

        $monthArr = [];
        while($startDate < $endDate) {
            //
            $currentDate = date('Y-m-d');
            $monthName = date('F', strtotime($startDate));
            $year = date('Y', strtotime($startDate));
            $startDate = date('Y-m-d', strtotime('first day of ' . $monthName . ' ' . $year)) . ' 00:00:00';
            $last_date = date('Y-m-d', strtotime('last day of ' . $monthName . ' ' . $year)) . ' 23:59:59';
            if ($last_date >= $currentDate) {
                $last_date = $currentDate. ' 23:59:59';
            }
            $monthArr[] = ['startDate' => $startDate, 'endDate' => $last_date];
            $startDate =  date('Y-m-d', strtotime('+1 month', strtotime($startDate)));

        }
        return $monthArr;

    }

    public function convertTimeZone($date, $timeZone){

        $dateTimeFormat = $date." ".date("H:i:s");
        $dateFrom = new \DateTime($dateTimeFormat, new \DateTimeZone(date_default_timezone_get()));
        $dateFrom->setTimezone(new \DateTimeZone($timeZone));
        $convertDateTime = $dateFrom->format('Y-m-d H:i:s');
        return $convertDateTime;
    }

    public static function getDateRangeBy4DayGap($startDate = null, $endDate = null, $day = 4)
    {
        $dateRange = [];
        if(!empty($startDate) && !empty($endDate) && $endDate >= $startDate) {
            do {
                $lastDate = date('Y-m-d', strtotime('+'.$day.' day', strtotime($startDate)));
                if($lastDate >= $endDate) {
                    $lastDate = $endDate;
                }
                $dateRange[] = [
                    'start_date' => $startDate,
                    'end_date' => $lastDate,
                ];
                $startDate = date('Y-m-d', strtotime('+1 day', strtotime($lastDate)));
            } while($startDate <= $endDate);
        }
        return $dateRange;
    }

    public function getDaysByMonthDateRange($startDate = null, $endDate = null)
    {
        $dateRange = [];
        if(!empty($startDate) && !empty($endDate) && $endDate >= $startDate) {
            do {
                $lastDate = (new \DateTime($startDate))->modify('last day of this month')->format('Y-m-d');
                if($lastDate >= $endDate) {
                    $lastDate = $endDate;
                }
                $yearMonth = date('Y-m', strtotime($startDate));
                $earlier = new \DateTime($startDate);
                $later = new \DateTime($lastDate);
                $days = $later->diff($earlier)->days;
                $dateRange[$yearMonth] = [
                    'days' => $days + 1,
                    'start_date' => $startDate,
                    'end_date' => $lastDate,
                ];
                $startDate = (new \DateTime($lastDate))->modify('first day of next month')->format('Y-m-d');
            } while($startDate <= $endDate);
        }
        return $dateRange;
    }

}