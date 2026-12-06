import ReactDOM from "react-dom/client";
import "@fontsource/dm-sans/400.css";
import "@fontsource/dm-sans/500.css";
import "@fontsource/dm-sans/600.css";
import "@fontsource/dm-sans/700.css";
import "@fontsource-variable/bricolage-grotesque/opsz.css";
import App from "./App";
import "./styles.css";
if (location.pathname === "/__recorder") {
  void import("./lib/cloud-capture").then(m => m.installCloudCapture());
} else {
  ReactDOM.createRoot(document.getElementById("root")!).render(<App />);
}
