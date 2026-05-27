export interface ApiError {
  status: false;
  message: string;
  httpStatus?: number;
}

export const normalizeError = (error: unknown): ApiError => {
  if (error && typeof error === "object" && "response" in error) {
    const axiosError = error as { response?: { status?: number; data?: { message?: string } } };
    return {
      status: false,
      message: axiosError.response?.data?.message ?? "Something went wrong",
      httpStatus: axiosError.response?.status,
    };
  }
  if (error instanceof Error) {
    return { status: false, message: error.message };
  }
  return { status: false, message: "An unexpected error occurred" };
};
