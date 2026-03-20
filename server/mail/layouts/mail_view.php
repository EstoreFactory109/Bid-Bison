<!DOCTYPE html>
<html>
<head>
    <title><?=$title?></title>
    <meta charset="utf-8" />
    <meta http-equiv="Content-Type" content="text/html; charset=utf-8" />
    <!-- <link href="https://fonts.googleapis.com/css2?family=Inter:wght@200;300;400;500;600;700;800&display=swap" rel="stylesheet"> -->
    <style>
        .bdr{border: 1px solid red}
        body{font-family: Poppins}
        @media (min-width: 1200px){.container{max-width: 1140px;}}
        /*@media (min-width: 992px){.container{max-width: 960px;}}
        @media (min-width: 768px){.container{max-width: 720px;}}
        @media (min-width: 576px){.container{max-width: 540px;}}*/
        .container, .container-fluid{width: 100%;padding-right: 0px;padding-left: 0px;margin-right: auto;margin-left: auto;}
        .row {display: inline-block; margin-right: -15px;margin-left: -15px;}
        .col-md-4 {display: inline-block;width: 30%;position: relative;padding-right: 15px;padding-left: 15px;vertical-align: top;}
        .row {margin-right: -15px;margin-left: -15px;}
        .text-right{text-align: right;}
        .d-block{display: block;}
        .mx-auto{margin-left: auto;margin-right: auto;}
        .mb-0 {margin-bottom: 0px;}
        .mb-4{margin-bottom: 20px}
        .mt-4{margin-top: 20px}
        p{margin-top: 2px;font-size: 15px;}

        table {
            width: 100%;
            border-collapse: collapse;
        }
        th, td {
            /* border: 1px solid #ddd; */
            padding: 8px;
            text-align: left;font-size: 13px;
        }
        .cus-table th, .cus-table td {
            border: 1px solid #ddd;
            padding: 8px;
            text-align: left;font-size: 13px;
        }

        th {
            background-color: #f2f2f2;
        }
        @font-face {
            font-family: 'Poppins';
            font-style: normal;
            font-weight: 200;
            font-display: swap;
            src: url(../fonts/Poppins250.ttf) format('ttf');
            /* unicode-range: U+0900-097F, U+1CD0-1CF9, U+200C-200D, U+20A8, U+20B9, U+25CC, U+A830-A839, U+A8E0-A8FF; */
        }
        @font-face {
            font-family: 'Poppins';
            font-style: bold;
            font-weight: 700;
            font-display: swap;
            src: url(../fonts/PoppinsBold700.ttf) format('ttf');
            /* unicode-range: U+0900-097F, U+1CD0-1CF9, U+200C-200D, U+20A8, U+20B9, U+25CC, U+A830-A839, U+A8E0-A8FF; */
        }
    </style>
</head>
<body >
<div class="container ">
    <table class=""  style="margin-bottom: 0px;margin-top: 30px;background-color: #f9ecec;background:linear-gradient(353deg, #ffeceb61, #dbaba8b0); height: 200px;border-radius: 10px;">
        <tr>
            <td class="" style="text-align: center;vertical-align: middle;">
                <img src="<?=$log_img?>" alt="" style="height: 60px;">
            </td>
        </tr>
    </table>
    <div class="cus-table " style="margin-top: 0px;padding:70px 40px;background-color:#fff">
        <h3 style="font-size:17px;margin-top:0px;font-weight: normal;">Dear <span style="color:#e6332a ;font-weight:700"><?=$user_name?>,</span></h3>
        <p style="line-height:28px">You've been invited from <b style="color: #000;">ESF(Estore Factory)</b>  to integrate your Amazon Advertising account with bidbison, is a software tool that helps you better analyze, optimize, and scale your Amazon investments.</p>

        <p style="line-height:28px">Please Click the button below to accept this invite and add your Advertisement Credentials.</p>
        <a href="<?=$invitation_url?>">
        <button style="background: #e6332a;color: #fff;border: none;padding: 14px 35px;font-size: 14px;font-weight: 600;cursor: pointer; margin-bottom: 20px;border-radius: 40px;">Accept</button>
        </a>
        <p style="line-height:28px;margin-bottom: 0;">Best regards, </p>
        <p style="line-height:28px;font-weight: bold;">Team Estore Factory</p>

    </div>
    <div style="margin-bottom: 30px;background-color:#f9ccca; text-align:center;border-radius: 10px;">
        <div style="margin-top: 0px;">
            <table style="">
                <tr>
                    <td class="" style="text-align:center;height:70px">
                        <div style="font-weight:400;font-size:14.2px; text-align:center"><span style="color:#000;margin-right:3px" href=""> Copyright &copy <b style="color: #e6332a;">Estore Factory</b> <?=date('Y')?>. All rights reserved.</span></div>
                    </td>
                </tr>
            </table>
        </div>
    </div>
</div>
</body>
</html>