// Shown directly above every payment button so the governing terms are conspicuous before purchase.
export const CheckoutPolicyNotice = ({ className = '' }: { className?: string }) => (
  <p className={`text-[11px] leading-relaxed text-muted-earth ${className}`}>
    By continuing to payment you agree to our{' '}
    <a href="/terms" target="_blank" rel="noopener" className="underline">Terms</a> and{' '}
    <a href="/terms#returns" target="_blank" rel="noopener" className="underline">Return Policy</a> (returns within 15 days of delivery; damage reported within 48 hours), and acknowledge our{' '}
    <a href="/privacy" target="_blank" rel="noopener" className="underline">Privacy Policy</a>.
  </p>
);
export default CheckoutPolicyNotice;
