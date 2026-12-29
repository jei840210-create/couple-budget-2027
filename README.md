# 2027 부부 가계부

2027년 부부 가계부 웹 앱 (PWA). 폰 홈 화면에 추가하면 앱처럼 열립니다.

- 주소: https://jei840210-create.github.io/couple-budget-2027/
- 저장소: https://github.com/jei840210-create/couple-budget-2027
- 배포: GitHub Pages가 `gh-pages` 브랜치 루트에서 빌드합니다. 고친 뒤에는 `main`과 `gh-pages` 두 브랜치에 같은 내용을 올려 주세요.

## 기능

- 2026년 12월 ~ 2027년 12월 월별 지출 기록 · 수정 · 삭제
- 항목별 지출(식비 · 장보기 · 외식 · 생활용품 · 교통 · 주거비 · 기타) 통계와 눌러서 모아 보기
- 인용 / 별봉이 구분, 전체 보기
- 월 예산 설정과 진행 바
- 엑셀용 CSV 내보내기 / CSV 가져오기
- 이번 달 내역 요약 복사 (자비스에 붙여넣기)
- 매트 블랙(기본) / 화이트 테마 전환
- 구글 · 이메일/비밀번호 로그인, 두 사람 실시간 동기화(부부 전용 가계부), 초대 링크
- 오프라인 셸 (서비스 워커)

## 데이터 저장 · 실시간 연동

Firebase 프로젝트 `couple-budget-2027` (서울 `asia-northeast3`)의 Authentication + Cloud Firestore를 씁니다. `millimeter-schedule` 프로젝트와는 완전히 분리되어 있습니다.

- 로그인하면 **부부 가계부(households)** 가 하나 만들어지고, 지출 기록은 그 안의 `items` 문서로 실시간(`onSnapshot`) 동기화됩니다.
- 설정(톱니) → **아내 초대하기** 에서 6자리 초대 코드와 `https://jei840210-create.github.io/couple-budget-2027/?invite=<CODE>` 링크를 복사해 보낼 수 있습니다. 별봉이가 그 링크로 들어와 로그인하면 자동으로 같은 가계부에 연결됩니다(최대 2명).
- 삭제는 `deleted: true` 로 표시해 두 사람 화면에서 함께 사라집니다. 저장되는 필드는 `id, date, who, category, amount, memo, pay, createdAt, updatedAt, deleted` 뿐입니다.
- 로그인 전이나 "로그인 없이 이 기기에만 저장해서 쓰기" 모드에서는 예전처럼 이 기기 브라우저의 `localStorage`(`tx:<id>`, `cfg:budget`, `cfg:theme`)에만 저장됩니다. 로그인하면 이 기기에 남아 있던 기록을 가계부로 옮길 수 있는 안내 카드가 나타납니다.
- 보안 규칙은 로그인한 그 가계부의 두 사람만 읽고 쓸 수 있으며, 초대 코드의 `ownerUid` 만이 초대를 만들고 지울 수 있습니다.

```js
// app.js 안의 Firebase 웹 설정은 공개용 식별자입니다 (보안은 Auth + Firestore 규칙으로 지킵니다)
```

## 홈 화면에 추가

- Android Chrome: 주소를 연 뒤 메뉴(⋮) → `앱 설치` 또는 `홈 화면에 추가`
- iPhone Safari: 공유 버튼 → `홈 화면에 추가`

## 파일

- `index.html` — 화면, 로그인 화면, 아이콘 스프라이트
- `styles.css` — 매트 블랙 / 화이트 테마, 로그인 · 설정 UI
- `app.js` — 기록 · 통계 · 예산 · CSV · 복사 · 테마 · 로그인 · 실시간 연동 · 초대
- `manifest.json`, `sw.js` — PWA 설치와 오프라인 셸 (Firebase SDK 포함)
- `icon-192.png`, `icon-512.png` — 앱 아이콘
