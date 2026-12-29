# 시험용 파일

- `test-cert.pem`, `test-key.pem`: HTTPS 시험(`test/https.test.ts`)에만 쓰는 자체 서명 인증서와 키예요. `main-pc.example.ts.net`과 `127.0.0.1` 이름으로 만든 가짜이고, 실제 기기·서비스와 상관없어요.
- `test-cert-moved.pem`: 같은 키로 만든 `new-pc.example.ts.net` 이름의 자체 서명 인증서예요. 메인 PC의 Tailscale 이름이 바뀌는 시험에 써요.
