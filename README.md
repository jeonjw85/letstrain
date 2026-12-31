<div align="center">

# Letstrain

승차권 자동 예매 로컬 웹 앱

![Node.js 20+](https://img.shields.io/badge/Node.js-20%2B-339933?logo=nodedotjs&logoColor=white)
![Rust](https://img.shields.io/badge/Rust-axum-orange?logo=rust&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-Vite-3178C6?logo=typescript&logoColor=white)
![Chrome](https://img.shields.io/badge/Chrome-automation-4285F4?logo=googlechrome&logoColor=white)

</div>

> [!CAUTION]
> **개인용으로만 사용, 재판매 금지**
>
> - 미결제 예약까지만 진행하며 결제는 자동으로 하지 않음
> - 예약 후 10분 이내에 직접 결제해야 함
> - 계정 정보는 `~/.letstrain/credentials.json`에 평문으로 저장됨
> - 사용으로 인한 계정 제재, 예약 실패, 결제 지연 등 어떤 손해도 책임지지 않음

## 실행

Node.js 20 이상, Rust, Google Chrome

```bash
npm install
npm run build
npm run server
```

http://127.0.0.1:8787

## 구성

- 웹(`src/`): Vite, TypeScript. 작업 추가 폼과 작업 목록 UI
- 백엔드(`server/`): Rust axum. 작업 상태 관리, 작업별 Node 워커 실행, REST API와 SSE
- 워커(`worker/`): Chrome 자동화로 로그인, 조회, 감시, 예매 수행

## 테스트

```bash
npm run typecheck
npm test
cd server && cargo test
```
