# Music (단일 HTML 무빌드 에디션)

React, Vite, npm, `package.json`, 빌드(`dist`) 없이 **오직 `index.html` 단일 파일 하나만으로** 실행되는 오프라인 MP3 보관함 및 맞춤 플레이리스트 웹 앱입니다.

## 특징

- **단일 파일 완결 구조**: `<style>`과 `<script>`가 모두 `index.html` 안에 포함되어 있으며, 외부 리소스는 Google Fonts CDN만 사용합니다.
- **무의존 Vercel API 포함 (`api/*.js`)**: `package.json`이나 `npm install` 없이도 동작하는 Vercel 서버리스 API(`health.js`, `home-category-tracks.js`, `search-music.js`, `resolve-link.js`, `lyrics.js`, `recommend-by-theme.js`, `recommend-similar.js`)가 모두 포함되어 있습니다.
- **더블 클릭 즉시 실행 (`file://`)**: 서버 없이 브라우저에서 `index.html`을 더블 클릭해도 내장 브라우저 API로 바로 동작하며, 설정 화면에서 배포된 Vercel 주소를 입력해 연결할 수도 있습니다.
- **GitHub + Vercel 무설정 즉시 배포**: 저장소에 그대로 업로드한 뒤 Vercel에서 프로젝트를 연결하면 빌드 커맨드 없이 `index.html`과 `/api/*` 엔드포인트가 함께 즉시 배포됩니다.
- **모든 핵심 기능 지원**:
  - 기분(`전체`, `최신 (2개월 미만)`, `팟캐스트`, `행복한 기분`, `운동` 등) × 장르(`팝`, `J-Pop`, `보컬로이드`, `K-Pop`, `힙합`, `R&B`, `시티팝`, `EDM`, `재즈` 등) 조합 추천 및 선택 조합으로 즉시 플레이리스트 생성
  - YouTube 전체 재생(Vercel 환경 자동 지원 + 제한 곡 미리듣기 자동 전환), 실시간 오디오 비주얼라이저, 재생 대기열
  - 로컬 MP3·오디오 파일 오프라인 IndexedDB 저장/교체/편집/다운로드 및 JSON 백업 내보내기/복원
  - 유사곡 자동 확장·테마 추천·보관함 선곡 플레이리스트 제작, `.m3u8` / `.csv` / 트랙 목록 내보내기
  - 실시간 싱크 가사(LRCLIB) 및 가사 A-B 구간 반복, 재생 속도(`0.5x ~ 2.0x`), 다크/라이트 테마·강조색·배경색 설정

