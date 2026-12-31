// 사이트 셀렉터/문구 패턴의 단일 출처. 사이트 개편 시 이 파일만 고친다.
// (2026-12-27 실제 사이트 DOM에서 확인한 값 기준)
export const SELECTORS = {
  popupDontShowCheckboxLabel: 'label:has-text("1일간 그만보기")',
  popupCloseButton: 'button.btn_pop-close:has-text("창닫기")',
  modalConfirmButton: 'button:has-text("확인")',

  loggedInMarker: 'a.btnGoLogout',
  loginTabMember: '.tab_bar button:has-text("회원번호")',
  loginTabEmail: '.tab_bar button:has-text("이메일 주소")',
  loginTabPhone: '.tab_bar button:has-text("휴대폰 번호")',
  loginIdInput: '#id',
  loginPasswordInput: '#password',
  loginSubmitButton: 'fieldset button.btn_bn-depblue:has-text("로그인")',

  stationStartTrigger: 'button.btn_pop-open[aria-label^="출발역 선택"]',
  stationEndTrigger: 'button.btn_pop-open[aria-label^="도착역 선택"]',
  stationModal: '.layerWrap.type_tranin-station-pop_wrap',
  stationSearchInput: '.layerWrap.type_tranin-station-pop_wrap input[name="searchTxt"]',
  stationLink: '.layerWrap.type_tranin-station-pop_wrap .travel-ch_list li a',
  stationSuggestionLink: '.layerWrap.type_tranin-station-pop_wrap .sch_wrap li a',
  stationSearchButton: '.layerWrap.type_tranin-station-pop_wrap button.btn_sch',

  dateTrigger: 'button.btn_d-day',
  dateModal: '.layerWrap.type_date-pop_wrap',
  dateCurrentMonth: '.layerWrap.type_date-pop_wrap .slick-slide.slick-current .datepicker p.date',
  dateInfoDay: '.layerWrap.type_date-pop_wrap p.info_day',
  dateDayLink: '.layerWrap.type_date-pop_wrap .slick-slide.slick-current .datepicker td:not(.disabled) a:not([aria-disabled="true"])',
  dateNextButton: '.layerWrap.type_date-pop_wrap .datepk_wrap .slick-next',
  datePrevButton: '.layerWrap.type_date-pop_wrap .datepk_wrap .slick-prev',
  dateTimeItem: '.layerWrap.type_date-pop_wrap .timeSelect li a',
  dateTimeEnabledItem: '.layerWrap.type_date-pop_wrap .timeSelect li a[aria-disabled="false"]',
  dateTimeNextButton: '.layerWrap.type_date-pop_wrap .timeSelect button.slick-next',
  dateApplyButton: '.layerWrap.type_date-pop_wrap button:has-text("적용")',

  passengersTrigger: 'button.btn_pop:has-text("명")',
  passengersModal: '.layerWrap.personnel_pop_wrap',
  adultCountValue: '.layerWrap.personnel_pop_wrap li:has(p:has-text("어른")) .flo_right span',
  adultUpButton: '.layerWrap.personnel_pop_wrap button[title="어른 인원 증가 버튼"]',
  adultDownButton: '.layerWrap.personnel_pop_wrap button[title="어른 인원 감소 버튼"]',
  passengersApplyButton: '.layerWrap.personnel_pop_wrap button:has-text("적용")',
  searchSubmitButton: 'button.btn_lookup:has-text("열차 조회")',

  resultRow: 'li.tckList',
  seatPriceBox: '.price_box',
  reserveTrayButton: 'button.reservbtn',
  reservationDetailFragment: '/ticket/reservation/detail',
  // 결과 행 내부(행 요소 기준 상대 셀렉터)
  rowGroup: '.tit_box .flag_wrap .blind',
  rowNumber: '.tit_box .num',
  rowTimeSpan: '.data_box h3 span',
  rowSeatLabel: '.price_box .txt_ch',
};

export const PATTERNS = {
  blockText: /CODE\s*:\s*-?\d+|매크로\s*,\s*개발자\s*도구|자동화된\s*요청으로\s*감지/,
  netfunnelText: /대기열|접속\s*대기|연결\s*대기|사용자가\s*많아\s*대기|waiting\s*room/i,
  soldOutText: /잔여석\s*없/,
  commErrorText: /통신\s*중\s*에러|잠시\s*후\s*다시\s*이용/,
  credentialErrorText: /일치하지|확인해\s*주|아이디[^\n]{0,20}오류|비밀번호[^\n]{0,20}오류|잠금\s*처리/,
  noResultText: /운행하는\s*열차가\s*없습니다|조회된\s*열차가\s*없습니다|검색\s*결과가\s*없습니다/,
};
