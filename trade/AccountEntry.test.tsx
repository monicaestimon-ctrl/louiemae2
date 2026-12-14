import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getFunctionName } from 'convex/server';
import type { ComponentProps } from 'react';
const mocks=vi.hoisted(()=>({signOut:vi.fn(),signIn:vi.fn(),ensure:vi.fn(),queries:vi.fn()}));
vi.mock('@convex-dev/auth/react',()=>({useAuthActions:()=>({signOut:mocks.signOut,signIn:mocks.signIn})}));
vi.mock('convex/react',()=>({useMutation:()=>mocks.ensure,useQuery:(ref:Parameters<typeof getFunctionName>[0],args:unknown)=>{mocks.queries(getFunctionName(ref),args);return getFunctionName(ref)==='holm:signInOptions'?{google:true}:null}}));
vi.mock('./PartnerHub',()=>({Hub:({ctx}:{ctx:{go:(route:string)=>void;toast:(message:string)=>void}})=><main><h1>Independent hub fixture</h1><button onClick={()=>ctx.go('welcome')}>Hub sign in</button><button onClick={()=>ctx.toast('Copied')}>Copy fixture</button></main>}));
import { AccountEntry } from './AccountEntry';
import { registerAccountSync, signOutOfHolm } from './holmSession';
const member:ComponentProps<typeof AccountEntry>['me']={signedIn:true,email:'member@example.test',displayName:'Member',businessName:'Studio',tradeStatus:'approved',verified:true,taxExemptApproved:false,partner:false,partnerTier:null,refCode:null,admin:false};
beforeEach(()=>{vi.resetAllMocks();mocks.ensure.mockResolvedValue(null);window.history.replaceState(null,'','/trade/#account');sessionStorage.clear();localStorage.clear();});
afterEach(()=>cleanup());
it('offers anonymous account sign-in without private application or catalog reads',async()=>{
 render(<AccountEntry me={{signedIn:false}} route="account"/>);
 fireEvent.click(await screen.findByRole('button',{name:'Sign in'},{timeout:5000}));expect(location.hash).toBe('#welcome');
 expect(mocks.queries).toHaveBeenCalledWith('holm:myApplication','skip');
 expect(mocks.queries.mock.calls.some(([name])=>name.startsWith('holm:catalog'))).toBe(false);
});
it('keeps OAuth on the independent welcome route',async()=>{
 mocks.signIn.mockResolvedValue(null);render(<AccountEntry me={{signedIn:false}} route="welcome"/>);
 fireEvent.click(await screen.findByRole('button',{name:'Continue with Google'},{timeout:5000}));
 await waitFor(()=>expect(mocks.signIn).toHaveBeenCalledWith('google',{redirectTo:'/trade/#welcome'}));
});
it.each([['sourcing','sourcing'],['welcome','account'],['https://outside.example','account']])('resumes a safe stored intent %s',async(stored,expected)=>{
 sessionStorage.setItem('hol:after',stored);render(<AccountEntry me={member} route="welcome"/>);
 await waitFor(()=>{expect(location.hash).toBe('#'+expected);expect(sessionStorage.getItem('hol:after')).toBeNull();});
});
it('retains private drafts on failed sign-out and prevents duplicate requests',async()=>{
 let reject!:(error:Error)=>void;mocks.signOut.mockImplementation(()=>new Promise((_resolve,fail)=>{reject=fail}));localStorage.setItem('hol:tray','private draft');
 render(<AccountEntry me={member} route="account"/>);fireEvent.click(await screen.findByRole('button',{name:'Log out'}));
 expect(screen.getByRole('button',{name:'Signing out…'})).toBeDisabled();fireEvent.click(screen.getByRole('button',{name:'Signing out…'}));expect(mocks.signOut).toHaveBeenCalledOnce();
 await act(async()=>reject(new Error('offline')));expect(screen.getByRole('alert')).toHaveTextContent('could not sign you out');expect(localStorage.getItem('hol:tray')).toBe('private draft');
});
it('saves pending account changes, then clears private local project state only after successful sign-out',async()=>{
 const order:string[]=[];const stop=vi.fn(()=>order.push('stop'));
 const off=registerAccountSync({drain:async()=>{order.push('drain')},stop});
 mocks.signOut.mockImplementation(async()=>{order.push('signOut')});localStorage.setItem('hol:tray','private draft');localStorage.setItem('hol:sync-deleted','{}');localStorage.setItem('hol:sync-seen','{}');localStorage.setItem('unrelated','keep');
 render(<AccountEntry me={member} route="account"/>);fireEvent.click(await screen.findByRole('button',{name:'Log out'}));
 await waitFor(()=>expect(location.hash).toBe('#welcome'));off();expect(order).toEqual(['drain','signOut','stop']);
 for(const key of ['hol:tray','hol:sync-deleted','hol:sync-seen'])expect(localStorage.getItem(key)).toBeNull();expect(localStorage.getItem('unrelated')).toBe('keep');
});
it('says it is saving while pending changes are saved, and shares one sign-out between both paths',async()=>{
 let saved!:()=>void;const off=registerAccountSync({drain:()=>new Promise<void>(done=>{saved=done}),stop:vi.fn()});
 mocks.signOut.mockResolvedValue(undefined);
 render(<AccountEntry me={member} route="account"/>);fireEvent.click(await screen.findByRole('button',{name:'Log out'}));
 expect((await screen.findByText('Saving your changes…')).closest('[aria-live="polite"]')).not.toBeNull();
 const after=vi.fn();const again=signOutOfHolm(mocks.signOut,after);
 await act(async()=>{saved();await again});
 await waitFor(()=>expect(location.hash).toBe('#welcome'));off();
 expect(mocks.signOut).toHaveBeenCalledOnce();expect(after).not.toHaveBeenCalled();expect(screen.queryByText('Saving your changes…')).toBeNull();
});
it('stays signed in, keeping private local state, when the member keeps unsaved changes',async()=>{
 const stop=vi.fn();const off=registerAccountSync({drain:async()=>false,stop});
 mocks.signOut.mockResolvedValue(undefined);localStorage.setItem('hol:tray','private draft');
 render(<AccountEntry me={member} route="account"/>);fireEvent.click(await screen.findByRole('button',{name:'Log out'}));
 await waitFor(()=>expect(screen.getByRole('button',{name:'Log out'})).toBeEnabled());off();
 expect(mocks.signOut).not.toHaveBeenCalled();expect(stop).not.toHaveBeenCalled();expect(localStorage.getItem('hol:tray')).toBe('private draft');expect(location.hash).toBe('#account');
});

it('keeps hub sign-in return intent and local feedback independent of inventory',async()=>{
 render(<AccountEntry me={{signedIn:false}} route="hub"/>);
 fireEvent.click(await screen.findByRole('button',{name:'Copy fixture'}));
 expect(screen.getByRole('status')).toHaveTextContent('Copied');
 fireEvent.click(screen.getByRole('button',{name:'Hub sign in'}));
 expect(location.hash).toBe('#welcome');expect(sessionStorage.getItem('hol:after')).toBe('hub');
 expect(mocks.queries.mock.calls.some(([name])=>name.startsWith('holm:catalog'))).toBe(false);
});
