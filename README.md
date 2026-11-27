# Music (SONA Vault)

AES-256-GCM 암호화 기반의 오프라인 MP3 보관함, 실시간 인기/최신 차트 탐색, 맞춤 플레이리스트 큐레이션, 그리고 실시간 싱크 가사·구간 반복 기능을 제공하는 풀스택 음악 웹 앱(PWA)입니다.

## 주요 기능

- **홈 탐색 & 무드·장르 필터 조합**: `전체`, `최신`, `팟캐스트`, `행복한 기분`, `운동`, `휴식`, `집중` 등 무드 필터와 `팝`, `J-Pop`, `보컬로이드`, `펑크·록`, `K-Pop`, `힙합`, `R&B`, `시티팝`, `EDM`, `재즈` 등 장르 필터를 독립적으로 조합해 추천곡을 탐색할 수 있습니다.
- **링크 추출 & 검색 MP3 변환**: YouTube, YouTube Music, SoundCloud, Melon, Spotify 및 일반 미디어 URL이나 곡 검색 결과를 320kbps MP3로 추출해 오프라인 보관함에 저장합니다.
- **클라이언트 측 AES-256-GCM 암호화 저장소**: 저장된 MP3 오디오 바이너리, 곡 메타데이터, 플레이리스트, 테마 설정을 Web Crypto API(AES-256-GCM / PBKDF2 150,000회)로 암호화해 브라우저 IndexedDB에 안전하게 보관하며 오프라인 상태에서도 즉시 재생됩니다.
- **맞춤 플레이리스트 스튜디오**:
  - 저장된 곡 없이 테마/분위기 문장만으로 자동 생성
  - 선택한 기준 곡과 유사한 스타일의 곡 N개(1~30곡) 자동 탐색 및 생성
  - 보관함 내 곡만 사용한 커스텀 구성 및 스와이프 삭제 / 5곡 추가 / 새로고침
- **실시간 싱크 가사 & 학습용 구간 반복**: 타임싱크 가사 자동 매칭, 시점(`±0.2s / ±0.5s`) 및 속도 드리프트 보정, A-B 가사 구간 반복, 0.25x~4.0x 피치 유지 재생 속도 조절.
- **플랫폼 연동 및 내보내기**: YouTube, Spotify, Melon 연동 및 `.m3u8` / 오프라인 MP3 일괄 다운로드 지원.
- **GitHub 공유용 소스 패키지 내보내기**: 앱 상단 유틸리티 바에서 비밀 키와 빌드 산출물을 제외한 깔끔한 GitHub 업로드용 ZIP(`sona-vault-github.zip`)을 바로 내려받을 수 있습니다.

## 기술 스택

- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS v4, Lucide Icons, Motion, Vite PWA (`workbox`)
- **Backend**: Node.js, Express, `tsx`, Multer, FFmpeg / FFprobe
- **Security**: Web Crypto API (`AES-256-GCM`, `PBKDF2`), SSRF URL 검증

## 시작하기 (로컬 실행)

### 사전 요구 사항
- Node.js 20+ (권장: Node.js 22)
- `ffmpeg` 및 `ffprobe` (시스템 PATH 설치)

### 설치 및 실행

```bash
# 1. 패키지 설치
npm install

# 2. 환경 변수 파일 생성
cp .env.example .env

# 3. 개발 서버 실행 (http://localhost:3000)
npm run dev
```

### 프로덕션 빌드 및 실행

```bash
npm run build
npm start
```

## 환경 변수 (`.env.example`)

| 변수명 | 필수 여부 | 설명 |
| --- | --- | --- |
| `GEMINI_API_KEY` | 선택 | 서버 측 Gemini 기반 보조 기능 사용 시 설정 |
| `APP_URL` | 선택 | 배포 도메인 및 OAuth 리다이렉트 기준 URL (`http://localhost:3000`) |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | 선택 | YouTube 플레이리스트 직접 내보내기 연동 시 설정 |
| `SPOTIFY_CLIENT_ID` / `SPOTIFY_CLIENT_SECRET` | 선택 | Spotify 플레이리스트 직접 생성 연동 시 설정 |

## GitHub에 공유하는 방법

```bash
git init
git add .
git commit -m "Initial commit: SONA Vault Music App"
git branch -M main
git remote add origin https://github.com/<USERNAME>/<REPO>.git
git push -u origin main
```

또는 실행 중인 앱 상단의 **GitHub 파일** 버튼을 눌러 `sona-vault-github.zip`을 내려받아 압축 해제한 뒤 GitHub 저장소에 바로 업로드할 수 있습니다. (`.env` 비밀 키, `node_modules/`, `dist/` 등은 자동 제외됩니다.)

## 라이선스

[MIT License](./LICENSE)
