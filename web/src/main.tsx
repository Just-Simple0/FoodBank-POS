import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { createQueryClient } from "./app/queryClient";
import { MotionProvider } from "./components/Motion";
import { Toaster } from "./components/Toaster";
import { startTextSize } from "./lib/textSize";
import { startKeyboardRoom } from "./lib/touch";
import "./styles.css";

// 첫 화면부터 이 PC에서 고른 글자 크기로 그린다(그리기 전이라 깜빡이지 않는다).
startTextSize();
startKeyboardRoom();

// 내 상태(누구로 들어와 있는지)만 여기 둔다. 화면에서 받은 자료는 직원마다 따로다(app/desk.ts).
const queryClient = createQueryClient();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <MotionProvider>
        <App />
        <Toaster />
      </MotionProvider>
    </QueryClientProvider>
  </StrictMode>,
);
