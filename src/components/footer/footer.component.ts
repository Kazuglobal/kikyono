import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

@Component({
  selector: 'app-footer',
  templateUrl: './footer.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FooterComponent {
  readonly currentYear = new Date().getFullYear();
  readonly showMap = signal(false);
  readonly submissionStatus = signal<'idle' | 'submitting' | 'success' | 'error'>('idle');
  readonly submissionMessage = signal('');

  async handleContactSubmit(event: Event): Promise<void> {
    event.preventDefault();
    const form = event.currentTarget;
    if (!(form instanceof HTMLFormElement) || this.submissionStatus() === 'submitting'
      || !form.reportValidity()) return;

    const data = Object.fromEntries(new FormData(form));
    this.submissionStatus.set('submitting');
    this.submissionMessage.set('送信中です…');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20_000);
    try {
      const response = await fetch('/api/contact', {
        method: 'POST',
        mode: 'same-origin',
        credentials: 'omit',
        referrerPolicy: 'strict-origin',
        cache: 'no-store',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
        signal: controller.signal,
      });
      if (response.status === 429) {
        this.fail('同じ内容の送信、または送信回数の上限を確認しました。時間をおいてお試しください。');
        return;
      }
      if ([400, 413, 415].includes(response.status)) {
        this.fail('お名前、メールアドレス、電話番号、文字数をご確認ください。');
        return;
      }
      if (response.status === 503) {
        this.fail('現在フォームを利用できません。時間をおいてお試しください。');
        return;
      }
      if (response.status !== 200 || !response.headers.get('content-type')?.startsWith('application/json')) {
        throw new Error('No receipt');
      }
      const result: unknown = await response.json();
      if (!result || typeof result !== 'object' || !('success' in result) || result.success !== true
        || !('requestId' in result) || typeof result.requestId !== 'string'
        || !/^violets-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(result.requestId)) {
        throw new Error('Invalid receipt');
      }
      form.reset();
      this.submissionStatus.set('success');
      this.submissionMessage.set('お問い合わせを受け付けました。受付ID：' + result.requestId);
    } catch {
      this.fail('送信結果を確認できませんでした。重複を避けるため、時間をおいてご確認ください。');
    } finally {
      clearTimeout(timeout);
    }
  }

  private fail(message: string): void {
    this.submissionStatus.set('error');
    this.submissionMessage.set(message);
  }
}
