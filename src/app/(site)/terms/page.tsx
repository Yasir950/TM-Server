import type { Metadata } from "next";
import Link from "next/link";
import { APP_NAME } from "@/lib/brand";
import { PRO_VIDEO_MINUTES } from "@/lib/plans";
import { Eyebrow } from "@/components/site/Site";

export const metadata: Metadata = {
  title: "Terms of service",
  description: `The terms that apply when you or your company use ${APP_NAME}.`,
};

// Baseline terms written to match how the product works today (Pro paid by card through Stripe, Enterprise arranged by hand).
// Have them reviewed before relying on them, and update UPDATED whenever the text changes.
const UPDATED = "December 27, 2026";

function H2({ children }: { children: React.ReactNode }) {
  return <h2 className="mt-12 text-2xl font-bold tracking-tight text-zinc-900">{children}</h2>;
}
const P = ({ children }: { children: React.ReactNode }) => <p className="mt-4 leading-7 text-zinc-600">{children}</p>;
const UL = ({ children }: { children: React.ReactNode }) => <ul className="mt-4 list-disc space-y-2 pl-6 leading-7 text-zinc-600">{children}</ul>;
const A = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <Link href={href} className="font-medium text-tm-blue underline-offset-2 hover:underline">
    {children}
  </Link>
);

export default function Terms() {
  return (
    <section className="bg-gradient-to-b from-tm-blue-light/60 to-tm-card to-[22rem]">
      <article className="mx-auto max-w-3xl px-4 py-20 sm:px-6 sm:py-24">
        <Eyebrow>Legal</Eyebrow>
        <h1 className="mt-4 text-4xl font-bold tracking-tight sm:text-5xl">Terms of service</h1>
        <p className="mt-4 text-sm text-zinc-500">Last updated: {UPDATED}</p>

        <P>
          These terms apply when you use the {APP_NAME} website, web app, desktop apps and mobile apps (together, the &ldquo;Service&rdquo;).
          By creating an account or using the Service you agree to them. If you use {APP_NAME} on behalf of a company, you agree to them for
          that company too.
        </P>

        <H2>Accounts</H2>
        <UL>
          <li>You need a valid email address to create an account. You sign in with one-time codes sent to it, so you are responsible for keeping access to that email account secure.</li>
          <li>Give accurate information, and don&apos;t create accounts for other people without their permission.</li>
          <li>You must be old enough to agree to these terms where you live, and in any case at least 16.</li>
        </UL>

        <H2>Company workspaces</H2>
        <P>
          A company workspace belongs to the company that created it. Its owners and admins decide who can join, what roles people have, how
          long messages are kept and which features are turned on, including activity tracking where the plan allows it. The company is
          responsible for its members&apos; use of the workspace and for having a lawful basis for any monitoring it turns on.
        </P>

        <H2>Your content</H2>
        <P>
          You and your company keep ownership of the messages, files, tasks, canvases and other content you put into {APP_NAME}. You give us
          permission to store, process and display that content only as needed to run the Service for you. How we handle personal information
          is described in our <A href="/privacy">privacy policy</A>.
        </P>

        <H2>Acceptable use</H2>
        <P>Don&apos;t use the Service to:</P>
        <UL>
          <li>break the law, or infringe anyone&apos;s rights, including intellectual property and privacy rights;</li>
          <li>send spam, malware or unsolicited bulk messages, including through invitations, webhooks or workflows;</li>
          <li>harass, threaten or abuse other people;</li>
          <li>try to get into accounts, workspaces or systems you aren&apos;t allowed to access, or disrupt the Service for others.</li>
        </UL>
        <P>We may suspend accounts or workspaces that break these rules, and will tell you why when we can.</P>

        <H2>Plans and payment</H2>
        <P>
          The Free plan costs nothing. Paid plans are listed on the <A href="/pricing">pricing page</A>. An owner or admin
          can start Pro from inside the app and pay by card; Enterprise is agreed with us directly. Payments are handled by Stripe, and we
          do not store card numbers.
        </P>
        <UL>
          <li>Pro is a subscription. It renews every month or year, whichever was chosen, and the card is charged automatically until it is cancelled.</li>
          <li>The price is per active member, guests included. When members join or leave, the next invoice is adjusted for the part of the period they were there.</li>
          <li>An owner or admin can cancel at any time in the app. Pro then stays on until the end of the period already paid for, and the company moves to the Free plan and its limits.</li>
          <li>If a payment fails, we try the card again. If it still cannot be paid, the company moves to the Free plan.</li>
          <li>If we change a price, we will tell affected companies before it applies to them.</li>
        </UL>

        <H2>Fair use of video on Pro</H2>
        <P>
          The Pro plan includes up to {PRO_VIDEO_MINUTES.toLocaleString("en-US")} video minutes per user per calendar month. The allowance is
          shared across the company: it is that number multiplied by the company&apos;s active members, and any member can use it. Unused
          minutes do not carry over.
        </P>
        <UL>
          <li>A video minute is one minute spent by one person in a call while anyone in it has a camera or screen share on. A 30-minute video call with 4 people uses 120 video minutes.</li>
          <li>Voice-only calls do not count.</li>
          <li>If a company goes over the limit, we will contact its owners or admins first to agree on lower use or a plan that fits. If it keeps going over after that, we may limit video calls for the company.</li>
          <li>We will not charge for extra minutes unless the company has agreed to it.</li>
        </UL>

        <H2>Availability and changes</H2>
        <P>
          We work to keep {APP_NAME} available and secure, but the Service is provided &ldquo;as is&rdquo;, without guarantees of uninterrupted
          availability. We may add, change or remove features. If we make a significant change to these terms we will update the date above
          and, where the change matters to you, tell you in the app or by email.
        </P>

        <H2>Ending your use</H2>
        <P>
          You can stop using the Service at any time and <A href="/delete-account">delete your account</A>. Company owners can delete their
          workspace from its settings, which removes its channels, messages and files.
        </P>

        <H2>Liability</H2>
        <P>
          To the extent the law allows, {APP_NAME} is not liable for indirect or consequential losses, or for loss of data or profits, arising
          from your use of the Service. Nothing in these terms limits liability that cannot be limited by law.
        </P>

        <H2>Contact</H2>
        <P>
          Questions about these terms? <A href="/contact">Contact us</A>.
        </P>
      </article>
    </section>
  );
}
