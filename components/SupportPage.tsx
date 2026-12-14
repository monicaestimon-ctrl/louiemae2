import { PerformancePreferences } from './PerformancePreferences';

import React, { useState, useEffect } from 'react';
import { FadeIn } from './FadeIn';
import {
    Truck, RotateCcw, HelpCircle, Mail, Shield, ChevronDown,
    Clock, Package, AlertCircle, Heart
} from 'lucide-react';

// --- FAQ Data ---
const FAQ_ITEMS = [
    {
        q: 'How long does shipping take?',
        a: 'Delivery service and timing depend on the item, stock, processing, destination, and carrier scheduling. We will share tracking and delivery updates once your order ships.'
    },
    {
        q: 'Do you offer free shipping?',
        a: 'Delivery charges depend on the items, destination, and service. Review the delivery charge at checkout or on your final quote before payment. Some orders require a delivery quote.'
    },
    {
        q: 'What is your return policy?',
        a: 'We accept returns within 15 days of delivery in original condition and packaging. Clothing must also be unworn and unwashed with tags attached. Refunds go to your original payment method once the returned item arrives and we confirm its condition. Please visit the Shipping & Returns section above for full details.'
    },
    {
        q: 'How do I know what size to order?',
        a: "Because we curate pieces from different makers and vendors, sizing can vary slightly between items. We recommend checking the size chart on each product page and, when in doubt, sizing up. If something doesn't fit just right, our return policy has you covered."
    },
    {
        q: 'Are your products made by Louie Mae?',
        a: "Currently, we personally curate every single piece in our collection from trusted vendors and artisans around the world. Each item is hand-selected to meet our standards for quality, style, and craftsmanship. Our dream is to one day offer exclusive Louie Mae-designed pieces alongside our curated selections — stay tuned!"
    },
    {
        q: 'How do I track my order?',
        a: "Once your order ships, you'll receive a confirmation email with a tracking number. You can use this to follow your package every step of the way. If you don't see a tracking email, check your spam folder or reach out to us at withlove@louiemae.com."
    },
    {
        q: 'Can I cancel or modify my order?',
        a: "We process orders quickly to get them to you fast! If you need to make a change, please contact us within 24 hours of placing your order and we'll do our best to accommodate. After that window, we may not be able to modify or cancel."
    },
    {
        q: 'Is my payment information secure?',
        a: 'Absolutely. We use industry-standard SSL encryption to protect your personal and payment information. We never store your full credit card details — all transactions are processed securely through our trusted payment partners.'
    },
    {
        q: 'Do you ship internationally?',
        a: "At this time, we ship within the United States. International shipping is something we're actively working toward — sign up for The Mae Letter to be the first to know when we expand!"
    },
    {
        q: 'What if my item arrives damaged?',
        a: "We're so sorry if that happens! Please contact us at withlove@louiemae.com within 48 hours of delivery with photos of the damage, and we'll make it right — whether that's a replacement or a full refund."
    },
];

// --- Section Nav ---
const SECTIONS = [
    { id: 'shipping', label: 'Shipping & Returns', icon: Truck },
    { id: 'faq', label: 'FAQ', icon: HelpCircle },
    { id: 'contact', label: 'Contact Us', icon: Mail },
    { id: 'privacy', label: 'Privacy Policy', icon: Shield },
];

interface SupportPageProps {
    section?: string;
}

export const SupportPage: React.FC<SupportPageProps> = ({ section }) => {
    const [openFaq, setOpenFaq] = useState<number | null>(null);
    const prevSectionRef = React.useRef<string | undefined>(undefined);

    // Scroll to the correct section whenever the section prop changes
    useEffect(() => {
        if (section && section !== prevSectionRef.current) {
            prevSectionRef.current = section;
            // Use requestAnimationFrame to ensure DOM is painted
            requestAnimationFrame(() => {
                const el = document.getElementById(`support-${section}`);
                if (el) {
                    el.scrollIntoView({ behavior: 'instant', block: 'start' });
                }
            });
        }
    }, [section]);

    const scrollToSection = (id: string) => {
        const el = document.getElementById(`support-${id}`);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };

    return (
        <main className="bg-cream min-h-screen pt-32 md:pt-40 pb-20">

            {/* Hero */}
            <div className="text-center px-6 mb-16">
                <FadeIn>
                    <p className="text-[10px] uppercase tracking-[0.3em] text-bronze mb-5 mx-auto">We're Here For You</p>
                    <h1 className="font-serif text-5xl md:text-7xl text-earth mb-6">Support</h1>
                    <p className="font-sans text-muted-earth text-sm max-w-lg mx-auto leading-relaxed">
                        Everything you need to know about shopping with Louie Mae — from shipping and returns to getting in touch.
                    </p>
                </FadeIn>
            </div>

            {/* Section Quick Nav */}
            <FadeIn delay={100}>
                <div className="flex flex-wrap justify-center gap-3 px-6 mb-20">
                    {SECTIONS.map((s) => (
                        <button
                            key={s.id}
                            onClick={() => scrollToSection(s.id)}
                            className="flex items-center gap-2 px-5 py-2.5 border border-earth/10 rounded-full text-[10px] uppercase tracking-widest text-muted-earth hover:text-earth hover:border-earth/30 hover:bg-white/50 transition-all"
                        >
                            <s.icon className="w-3.5 h-3.5" />
                            {s.label}
                        </button>
                    ))}
                </div>
            </FadeIn>

            <div className="max-w-3xl mx-auto px-6 space-y-24">

                {/* ═══════════════════════════════════════════
                SHIPPING & RETURNS
            ═══════════════════════════════════════════ */}
                <section id="support-shipping">
                    <FadeIn>
                        <div className="flex items-center gap-3 mb-8">
                            <div className="w-10 h-10 rounded-full bg-earth/5 flex items-center justify-center">
                                <Truck className="w-5 h-5 text-bronze" />
                            </div>
                            <h2 className="font-serif text-3xl md:text-4xl text-earth">Shipping & Returns</h2>
                        </div>

                        {/* Shipping */}
                        <div className="mb-12">
                            <h3 className="font-serif text-xl text-earth mb-4 flex items-center gap-2">
                                <Package className="w-4 h-4 text-bronze/60" /> Shipping
                            </h3>
                            <div className="bg-white/60 rounded-2xl border border-earth/5 p-6 md:p-8 space-y-4">
                                <p className="font-sans text-earth/80 text-sm leading-relaxed">
                                    Delivery service and charges depend on your items and destination. Review the delivery charge at checkout or on your final quote before payment. Some orders require a delivery quote.
                                </p>
                                <p className="font-sans text-earth/80 text-sm leading-relaxed">
                                    Timing depends on availability, order processing, destination, and carrier scheduling. Contact us before ordering if you need a specific arrival date or special delivery arrangements.
                                </p>
                                <div className="flex items-start gap-3 bg-cream/80 rounded-xl p-4 mt-4">
                                    <Clock className="w-4 h-4 text-bronze mt-0.5 flex-shrink-0" />
                                    <div>
                                        <p className="font-sans text-earth text-xs font-medium uppercase tracking-wider mb-1">Estimated Delivery</p>
                                        <p className="font-sans text-muted-earth text-sm">Tracking and delivery updates provided after dispatch</p>
                                    </div>
                                </div>
                                <p className="font-sans text-muted-earth text-xs italic">
                                    Once your order ships, you'll receive a tracking number via email so you can follow it every step of the way.
                                </p>
                            </div>
                        </div>

                        {/* Returns */}
                        <div>
                            <h3 className="font-serif text-xl text-earth mb-4 flex items-center gap-2">
                                <RotateCcw className="w-4 h-4 text-bronze/60" /> Returns
                            </h3>
                            <div className="bg-white/60 rounded-2xl border border-earth/5 p-6 md:p-8 space-y-4">
                                <p className="font-sans text-earth/80 text-sm leading-relaxed">
                                    We want you to love every piece you receive. If something isn't quite right, we accept returns within <strong>15 days of delivery</strong>.
                                </p>
                                <p className="font-sans text-earth/80 text-sm leading-relaxed">
                                    Customers pay return shipping for ordinary furniture returns. Louie Mae covers return shipping for ordinary home décor and clothing returns. We refund the original delivery charge. Refunds are issued to your original payment method once the returned item arrives and we confirm its condition. For furniture that arrives damaged, contact us within 48 hours of delivery with photos for a replacement or a full refund.
                                </p>
                                <div className="space-y-3">
                                    <p className="font-sans text-earth text-xs font-medium uppercase tracking-wider">To be eligible for a return:</p>
                                    <ul className="space-y-2">
                                        {[
                                            'Items must be in their original condition and packaging',
                                            'Clothing must be unworn and unwashed, with all original tags attached',
                                            'Furniture must be unused, undamaged by use, and packed for safe carrier pickup',
                                            'Return must be initiated within 15 days of delivery date',
                                        ].map((item, i) => (
                                            <li key={i} className="flex items-start gap-2 text-sm text-muted-earth">
                                                <span className="w-1.5 h-1.5 rounded-full bg-bronze/40 mt-1.5 flex-shrink-0" />
                                                {item}
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                                <div className="flex items-start gap-3 bg-cream/80 rounded-xl p-4 mt-4">
                                    <AlertCircle className="w-4 h-4 text-muted-earth mt-0.5 flex-shrink-0" />
                                    <p className="font-sans text-muted-earth text-sm">
                                        To start a return, please email us at <a href="mailto:withlove@louiemae.com" className="text-bronze underline">withlove@louiemae.com</a> with your order number and reason for return. We'll guide you through the process.
                                    </p>
                                </div>
                            </div>
                        </div>
                    </FadeIn>
                </section>

                {/* Decorative divider */}
                <div className="flex items-center justify-center gap-4">
                    <div className="h-px w-16 bg-earth/10" />
                    <div className="w-1.5 h-1.5 rounded-full bg-bronze/30" />
                    <div className="h-px w-16 bg-earth/10" />
                </div>

                {/* ═══════════════════════════════════════════
                FAQ
            ═══════════════════════════════════════════ */}
                <section id="support-faq">
                    <FadeIn>
                        <div className="flex items-center gap-3 mb-8">
                            <div className="w-10 h-10 rounded-full bg-earth/5 flex items-center justify-center">
                                <HelpCircle className="w-5 h-5 text-bronze" />
                            </div>
                            <h2 className="font-serif text-3xl md:text-4xl text-earth">Frequently Asked Questions</h2>
                        </div>

                        <div className="space-y-3">
                            {FAQ_ITEMS.map((faq, idx) => (
                                <div key={idx} className="bg-white/60 rounded-xl border border-earth/5 overflow-hidden">
                                    <button
                                        onClick={() => setOpenFaq(openFaq === idx ? null : idx)}
                                        className="w-full flex items-center justify-between p-5 text-left group"
                                    >
                                        <span className="font-serif text-base text-earth group-hover:text-bronze transition-colors pr-4">{faq.q}</span>
                                        <ChevronDown
                                            className={`w-4 h-4 text-muted-earth flex-shrink-0 transition-transform duration-300 ${openFaq === idx ? 'rotate-180 text-bronze' : ''}`}
                                        />
                                    </button>
                                    <div
                                        className={`overflow-hidden transition-all duration-300 ${openFaq === idx ? 'max-h-96 opacity-100' : 'max-h-0 opacity-0'}`}
                                    >
                                        <div className="px-5 pb-5 border-t border-earth/5 pt-4">
                                            <p className="font-sans text-muted-earth text-sm leading-relaxed">{faq.a}</p>
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </FadeIn>
                </section>

                {/* Decorative divider */}
                <div className="flex items-center justify-center gap-4">
                    <div className="h-px w-16 bg-earth/10" />
                    <div className="w-1.5 h-1.5 rounded-full bg-bronze/30" />
                    <div className="h-px w-16 bg-earth/10" />
                </div>

                {/* ═══════════════════════════════════════════
                CONTACT US
            ═══════════════════════════════════════════ */}
                <section id="support-contact">
                    <FadeIn>
                        <div className="flex items-center gap-3 mb-8">
                            <div className="w-10 h-10 rounded-full bg-earth/5 flex items-center justify-center">
                                <Mail className="w-5 h-5 text-bronze" />
                            </div>
                            <h2 className="font-serif text-3xl md:text-4xl text-earth">Contact Us</h2>
                        </div>

                        <div className="bg-white/60 rounded-2xl border border-earth/5 p-6 md:p-8 mb-8">
                            <p className="font-sans text-earth/80 text-sm leading-relaxed mb-6">
                                We'd love to hear from you! Whether you have a question about an order, need help with sizing, or just want to say hello — we're here and happy to help.
                            </p>

                            <div className="flex items-center gap-3 bg-cream/80 rounded-xl p-4 mb-8">
                                <Mail className="w-4 h-4 text-bronze flex-shrink-0" />
                                <div>
                                    <p className="font-sans text-earth text-xs font-medium uppercase tracking-wider mb-0.5">Email Us Directly</p>
                                    <a href="mailto:withlove@louiemae.com" className="font-serif text-bronze text-lg hover:underline">withlove@louiemae.com</a>
                                </div>
                            </div>

                            <div className="space-y-4">
                                <h3 className="font-serif text-2xl text-earth">Email our support team</h3>
                                <p className="font-sans text-muted-earth text-sm leading-relaxed">
                                    Include your order number and how we can help. For damage, email us within 48 hours of delivery and attach photos. We offer a replacement or a full refund.
                                </p>
                                <a
                                    href="mailto:withlove@louiemae.com"
                                    className="w-full bg-earth text-cream focus-visible:!outline-earth py-4 rounded-lg text-[10px] uppercase tracking-[0.2em] hover:bg-bronze transition-colors flex items-center justify-center gap-2"
                                >
                                    <Mail className="w-3.5 h-3.5" aria-hidden="true" /> Open your email app
                                </a>
                                <p className="font-sans text-muted-earth text-xs leading-relaxed">
                                    Send your message from your email app. If it does not open, copy withlove@louiemae.com into your preferred email service.
                                </p>
                            </div>
                        </div>
                    </FadeIn>
                </section>

                {/* Decorative divider */}
                <div className="flex items-center justify-center gap-4">
                    <div className="h-px w-16 bg-earth/10" />
                    <div className="w-1.5 h-1.5 rounded-full bg-bronze/30" />
                    <div className="h-px w-16 bg-earth/10" />
                </div>

                {/* ═══════════════════════════════════════════
                PRIVACY POLICY
            ═══════════════════════════════════════════ */}
                <section id="support-privacy">
                    <FadeIn>
                        <div className="flex items-center gap-3 mb-8">
                            <div className="w-10 h-10 rounded-full bg-earth/5 flex items-center justify-center">
                                <Shield className="w-5 h-5 text-bronze" />
                            </div>
                            <h2 className="font-serif text-3xl md:text-4xl text-earth">Privacy Policy</h2>
                        </div>

                        <div className="bg-white/60 rounded-2xl border border-earth/5 p-6 md:p-8 space-y-8">
                            <p className="font-sans text-muted-earth text-sm">See our <a href="/privacy" className="underline text-earth">full privacy policy</a> for information about your data and rights.</p>

                            <section className="space-y-3" aria-label="Optional performance measurements">
                                <h3 className="font-serif text-xl text-earth">Optional performance measurements</h3>
                                <p className="text-sm text-muted-earth">These measurements are off unless you opt in. We collect page-load, visual-stability and interaction timings, a public page type, mobile or desktop class, release version and a random token for one page visit. We do not include full URLs, account information, referral details or delivery information in these measurements. Reports use a 28-day window; hourly cleanup removes expired observations and may take longer after an interruption. Hosting providers may separately process connection metadata.</p>
                                <PerformancePreferences className="min-h-11 border border-earth/30 rounded-full px-5 py-2 text-earth" />
                                <p><a href="/privacy" className="underline text-earth">Read the full privacy policy</a></p>
                            </section>

                            <div className="border-t border-earth/10 pt-6">
                                <h3 className="font-serif text-lg text-earth mb-2">Questions?</h3>
                                <p className="font-sans text-muted-earth text-sm leading-relaxed">
                                    If you have any questions about this Privacy Policy or how we handle your data, please reach out to us at{' '}
                                    <a href="mailto:withlove@louiemae.com" className="text-bronze underline">withlove@louiemae.com</a>.
                                </p>
                            </div>
                        </div>
                    </FadeIn>
                </section>

                {/* ═══════════════════════════════════════════
                THANK YOU
            ═══════════════════════════════════════════ */}
                <FadeIn>
                    <div className="text-center py-12 border-t border-earth/10">
                        <Heart className="w-6 h-6 text-bronze/40 mx-auto mb-4" />
                        <h3 className="font-serif text-2xl md:text-3xl text-earth mb-3">Thank You</h3>
                        <p className="font-sans text-muted-earth text-sm max-w-md mx-auto leading-relaxed mb-2">
                            Thank you for being part of the Louie Mae family. We are truly grateful for your support and trust. Every order, every message, and every visit means the world to us.
                        </p>
                        <p className="font-serif text-muted-earth text-base italic mt-4">
                            simply, mae
                        </p>
                    </div>
                </FadeIn>

            </div>
        </main>
    );
};
