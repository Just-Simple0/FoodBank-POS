import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router/dom";
import { createQueryClient } from "./app/queryClient";
import { createRouter } from "./app/router";
import { MotionProvider } from "./components/Motion";
import { Toaster } from "./components/Toaster";
import { startTextSize } from "./lib/textSize";
import { startKeyboardRoom } from "./lib/touch";
import "./styles.css";

// 첫 화면부터 이 PC에서 고른 글자 크기로 그린다(그리기 전이라 깜빡이지 않는다).
startTextSize();
startKeyboardRoom();

const queryClient = createQueryClient();
const router = createRouter();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <MotionProvider>
        <RouterProvider router={router} />
        <Toaster />
      </MotionProvider>
    </QueryClientProvider>
  </StrictMode>,
);
