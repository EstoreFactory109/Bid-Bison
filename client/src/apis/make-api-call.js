import axios from "axios";
import { ENDPOINT } from "../config";
import { message } from "antd";

// admin = 1
// user = 2
// seller = 3
// sub user = 4  (sub user)

const getToken = () => {
  const usertype = localStorage.getItem("user_type");
  const token_type = localStorage.getItem("token_type");
  const token =
    localStorage.getItem("user_type") == 1 ||
    localStorage.getItem("user_type") == 3 ||
    localStorage.getItem("user_type") == 4
      ? localStorage.getItem("token")
      : localStorage.getItem("user_type") == 2 &&
        localStorage.getItem("token_type") === "main_token"
      ? localStorage.getItem("token")
      : localStorage.getItem("sub_user_token");
  return {
    usertype,
    token_type,
    token,
  };
};

// const getToken = () => localStorage.getItem("token");

// Common function for making API calls
export const MakeApiCall = async (
  url,
  method = "get",
  data = null,
  withBearer = false,
  isFormData = false
) => {
  try {
    const headers = {
      "Content-Type": isFormData ? "multipart/form-data" : "application/json",
    };

    if (withBearer) {
      if (getToken()?.token) {
        headers["Authorization"] = `Bearer ${getToken()?.token}`;
      }
    }
    const url_ = ENDPOINT + url;
    const response = await axios({
      method,
      url: url_,
      data: data || null,
      headers,
    });

    return { status: true, data: response.data };
  } catch (error) {
    const httpStatus = error?.response?.status;
    const errorMessage = error?.response?.data?.message || "Something went wrong";

    if (httpStatus === 401 && withBearer) {
      localStorage.clear();
      window.location.assign("/sign-in");
      return { status: false, message: "Session expired" };
    }

    return { status: false, message: errorMessage };
  }
};