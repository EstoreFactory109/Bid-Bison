// src/ColumnChart.js
import React from "react";
import Chart from "react-apexcharts";

const ColumnChart = () => {
  const options = {
    chart: {
      type: "bar",
      height: 350,
    },
    plotOptions: {
      bar: {
        distributed: true, // Enable distributed mode
        columnWidth: "45%",
      },
    },
    colors: [
      "#010071",
      "#27185e",
      "#3a2453",
      "#7a493b",
      "#bf702c",
      "#f08d2c",
      "#d5a12b",
      "#bba22c",
      "#55ab32",
      "#03734e",
      "#01375f",
      "#01375f",
      "#001c68",
    ],

    xaxis: {
      categories: [
        "January",
        "February",
        "March",
        "April",
        "May",
        "June",
        "July",
        "August",
        "September",
        "October",
        "November",
        "December",
      ],
    },
  };

  const series = [
    {
      name: "Sales",
      data: [130, 110, 75, 80, 60, 58, 50, 62, 70, 82, 150, 180],
    },
  ];

  return (
    <div>
      <Chart options={options} series={series} type="bar" height={350} />
    </div>
  );
};

export default ColumnChart;
