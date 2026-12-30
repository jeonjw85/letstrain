import { describe, it, expect } from 'vitest';
import { isBlockText, isNetfunnelText, isSoldOutText, isCommErrorText, isCredentialErrorText } from '../../worker/detect.mjs';

describe('detect', () => {
  it.each([
    ['매크로, 개발자도구 등 미허가 도구 사용 시 이용이 제한될 수 있습니다.', true],
    ['CODE : -8003', true],
    ['자동화된 요청으로 감지되어 차단되었습니다', true],
    ['열차 조회', false],
  ])('isBlockText(%s) === %s', (t, v) => expect(isBlockText(t)).toBe(v));
  it.each([
    ['서비스 연결대기 중입니다. 현재 사용자가 많아 대기 중입니다.', true],
    ['대기열', true],
    ['waiting room', true],
    ['열차 조회', false],
  ])('isNetfunnelText(%s) === %s', (t, v) => expect(isNetfunnelText(t)).toBe(v));
  it('잔여석없음', () => {
    expect(isSoldOutText('잔여석없음')).toBe(true);
    expect(isSoldOutText('잔여석 없음')).toBe(true);
    expect(isSoldOutText('좌석')).toBe(false);
  });
  it('통신 오류', () => {
    expect(isCommErrorText('통신 중 에러가 발생하였습니다. 잠시 후 다시 이용바랍니다.')).toBe(true);
    expect(isCommErrorText('열차 조회')).toBe(false);
  });
  it('자격증명 오류는 정적 안내 문구와 구분한다', () => {
    expect(isCredentialErrorText('아이디 또는 비밀번호가 일치하지 않습니다.')).toBe(true);
    expect(isCredentialErrorText('비밀번호를 확인해 주세요')).toBe(true);
    expect(isCredentialErrorText('로그인 5회 실패 시 로그인할 수 없습니다.')).toBe(false);
    expect(isCredentialErrorText('비밀번호')).toBe(false);
  });
});
