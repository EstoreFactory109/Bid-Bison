import { Link } from "react-router-dom";

// Deprecated: use logger.ts instead of GlobalDebug for production log suppression.
// Kept for backward compatibility — App.tsx no longer calls this.
export const GlobalDebug = (function () {
  const savedConsole = console;
  return function (debugOn: boolean) {
    if (debugOn === false) {
      (console as unknown as Record<string, () => void>).log = function () {};
      (console as unknown as Record<string, () => void>).info = function () {};
      (console as unknown as Record<string, () => void>).warn = function () {};
      (console as unknown as Record<string, () => void>).error = function () {};
    } else {
      Object.assign(console, savedConsole);
    }
  };
})();

let _linkCounter = 0;
export const GetLinks = (path: string, label: React.ReactNode) => {
  const id = `nav-link-${++_linkCounter}`;
  return (
    <Link id={id} to={{ pathname: path }}>
      {label}
    </Link>
  );
};
