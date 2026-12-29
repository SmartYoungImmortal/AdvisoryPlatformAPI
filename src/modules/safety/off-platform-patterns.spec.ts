import { findOffPlatformKinds } from './off-platform-patterns';

/** The cases mirror the web app's `chat-logic.test.ts`, with a few more forms. */
describe('findOffPlatformKinds', () => {
  it.each([
    ['ขอเบอร์ติดต่อได้ไหมครับ 089-123-4567 จะได้คุยนอกแอป', ['phone number']],
    ['แอดไลน์มาได้เลยครับ LINE: @sarawut.dev จะส่งโจทย์ให้ก่อน', ['line id']],
    ['โอนตรงเข้าบัญชีได้ไหมครับ กสิกร 123-4-56789-0', ['bank account']],
    ['ส่งอีเมลมาที่ kanya.law@gmail.com ก็ได้ค่ะ', ['email address']],
    ['ทักมาที่ https://line.me/ti/p/abc ได้เลย', ['outside link']],
    [
      'ไลน์ @advisor_k นะคะ หรือโทร +66 81 234 5678',
      ['line id', 'phone number'],
    ],
    ['โทร 089 123 4567', ['phone number']],
    ['ไอดีไลน์: somchai99', ['line id']],
    ['my line id: somchai99', ['line id']],
    ['พร้อมเพย์ 1234567890', ['bank account']],
    ['see www.example.com/me', ['outside link']],
  ])('reads %s as %j', (text, kinds) => {
    expect(findOffPlatformKinds(text)).toEqual(kinds);
  });

  it.each([
    'ราคา 1,200 บาท นัด 14:00 วันที่ 2026-09-12',
    'แนบแบบ ภ.ง.ด.90 ที่กรอกไว้แล้วค่ะ',
    'ถ้าสะดวกผมนัดชดเชยให้ฟรีอีก 30 นาทีก็ได้ครับ',
    'the deadline is in line with the plan',
    'meet @ 10.30',
  ])('leaves %s alone', (text) => {
    expect(findOffPlatformKinds(text)).toEqual([]);
  });

  it('names a kind once however often it appears', () => {
    expect(findOffPlatformKinds('089-123-4567 หรือ 081-234-5678')).toEqual([
      'phone number',
    ]);
  });
});
