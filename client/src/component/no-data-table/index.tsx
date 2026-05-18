import { ConfigProvider, Table } from "antd";
import { useTheme } from "../../app/theme/ThemeContext";

const NoDataTable = ({ type, columns }) => {
  const { mode } = useTheme();
  const fillAlter = mode === "dark" ? "#151922" : "#F2F4F7";

  return (
    <ConfigProvider theme={{ token: { colorFillAlter: fillAlter } }}>
      <Table
        columns={columns}
        dataSource={[]}
        loading={type === "loading"}
        pagination={false}
        scroll={{ x: true }}
      />
    </ConfigProvider>
  );
};

export default NoDataTable;
