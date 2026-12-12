//! Small Anchor program used to record real transaction fixtures against a
//! local validator. Each instruction exercises one feature once: account
//! creation (PDA + `InitSpace`), custom errors, events, compute-unit usage and
//! a CPI to the System Program.

use anchor_lang::prelude::*;
use anchor_lang::system_program::{transfer, Transfer};

declare_id!("Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS");

/// Highest value accepted by `set_limit`.
pub const MAX_LIMIT: u8 = 100;

#[program]
pub mod counter {
    use super::*;

    /// Creates the `counter` PDA for the signing authority.
    pub fn initialize(ctx: Context<Initialize>, name: String) -> Result<()> {
        let counter = &mut ctx.accounts.counter;
        counter.authority = ctx.accounts.authority.key();
        counter.count = 0;
        counter.bump = ctx.bumps.counter;
        counter.limit = None;
        counter.name = name;
        Ok(())
    }

    /// Adds `amount` to the counter. Fails with `Overflow` (6000) on u64 overflow.
    pub fn increment(ctx: Context<UpdateCounter>, amount: u64) -> Result<()> {
        let counter = &mut ctx.accounts.counter;
        counter.count = counter
            .count
            .checked_add(amount)
            .ok_or(CounterError::Overflow)?;

        emit!(CounterIncremented {
            counter: counter.key(),
            count: counter.count,
        });
        Ok(())
    }

    /// Stores an optional limit. Fails with `LimitTooHigh` (6001) above `MAX_LIMIT`.
    pub fn set_limit(ctx: Context<UpdateCounter>, limit: u8) -> Result<()> {
        require!(limit <= MAX_LIMIT, CounterError::LimitTooHigh);
        ctx.accounts.counter.limit = Some(limit);
        Ok(())
    }

    /// Spends compute units in a loop. A few hundred iterations stay far below
    /// the default 200k CU budget; around a million iterations exceed it.
    pub fn burn_compute(_ctx: Context<BurnCompute>, iterations: u32) -> Result<()> {
        let mut acc: u64 = 0;
        for i in 0..iterations {
            acc = (acc ^ u64::from(i))
                .wrapping_mul(0x9E37_79B9_7F4A_7C15)
                .rotate_left(7);
        }
        msg!("burn_compute: iterations={} acc={}", iterations, acc);
        Ok(())
    }

    /// Moves `amount` lamports from the authority to the counter PDA through a
    /// CPI to the System Program.
    pub fn transfer_lamports(ctx: Context<TransferLamports>, amount: u64) -> Result<()> {
        let cpi_ctx = CpiContext::new(
            ctx.accounts.system_program.key(),
            Transfer {
                from: ctx.accounts.authority.to_account_info(),
                to: ctx.accounts.counter.to_account_info(),
            },
        );
        transfer(cpi_ctx, amount)
    }
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        init,
        payer = authority,
        space = 8 + Counter::INIT_SPACE,
        seeds = [b"counter", authority.key().as_ref()],
        bump
    )]
    pub counter: Account<'info, Counter>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateCounter<'info> {
    pub authority: Signer<'info>,

    #[account(
        mut,
        seeds = [b"counter", authority.key().as_ref()],
        bump = counter.bump,
        has_one = authority
    )]
    pub counter: Account<'info, Counter>,
}

#[derive(Accounts)]
pub struct BurnCompute<'info> {
    pub authority: Signer<'info>,
}

#[derive(Accounts)]
pub struct TransferLamports<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        mut,
        seeds = [b"counter", authority.key().as_ref()],
        bump = counter.bump,
        has_one = authority
    )]
    pub counter: Account<'info, Counter>,

    pub system_program: Program<'info, System>,
}

#[account]
#[derive(InitSpace)]
pub struct Counter {
    pub authority: Pubkey,
    pub count: u64,
    pub bump: u8,
    pub limit: Option<u8>,
    #[max_len(32)]
    pub name: String,
}

#[event]
pub struct CounterIncremented {
    pub counter: Pubkey,
    pub count: u64,
}

#[error_code]
pub enum CounterError {
    #[msg("Counter overflow")]
    Overflow,
    #[msg("Limit must be 100 or less")]
    LimitTooHigh,
}
