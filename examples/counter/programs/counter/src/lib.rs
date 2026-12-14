//! Small Anchor program used to record real transaction fixtures against a
//! local validator. Each instruction exercises one feature once: account
//! creation (PDA + `InitSpace`), custom errors, events (`emit!` and `emit_cpi!`),
//! compute-unit usage, a CPI to the System Program, a PDA seeded by a field of
//! another account and zero-copy accounts (C layout with padding, and packed).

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

    /// Same as `increment`, but emits `CounterIncremented` through a self-CPI
    /// (`emit_cpi!`), so the event lands in the inner instructions.
    pub fn increment_cpi_event(ctx: Context<UpdateCounterCpiEvent>, amount: u64) -> Result<()> {
        let counter = &mut ctx.accounts.counter;
        counter.count = counter
            .count
            .checked_add(amount)
            .ok_or(CounterError::Overflow)?;
        let event = CounterIncremented {
            counter: counter.key(),
            count: counter.count,
        };

        emit_cpi!(event);
        Ok(())
    }

    /// Creates the `note` PDA, seeded by the `authority` field stored in the
    /// counter account (not by a signer key).
    pub fn create_note(ctx: Context<CreateNote>, text: String) -> Result<()> {
        let note = &mut ctx.accounts.note;
        note.counter = ctx.accounts.counter.key();
        note.text = text;
        Ok(())
    }

    /// Creates and fills the two zero-copy accounts with fixed, non-zero values.
    pub fn init_gauges(ctx: Context<InitGauges>) -> Result<()> {
        let owner = ctx.accounts.authority.key();

        let mut gauge = ctx.accounts.gauge.load_init()?;
        gauge.kind = 7;
        gauge.big = (1u128 << 100) + 3;
        gauge.flags = 0x0102;
        gauge.total = 123_456_789;
        gauge.owner = owner;
        gauge.samples = [1, 2, 3, 4, 5];
        gauge.last = -42;

        let mut packed = ctx.accounts.packed_gauge.load_init()?;
        packed.kind = 9;
        packed.total = 42;
        packed.owner = owner;
        Ok(())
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

#[event_cpi]
#[derive(Accounts)]
pub struct UpdateCounterCpiEvent<'info> {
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
pub struct CreateNote<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    pub counter: Account<'info, Counter>,

    #[account(
        init,
        payer = payer,
        space = 8 + Note::INIT_SPACE,
        seeds = [b"note", counter.authority.as_ref()],
        bump
    )]
    pub note: Account<'info, Note>,

    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct InitGauges<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        init,
        payer = authority,
        space = 8 + std::mem::size_of::<Gauge>(),
        seeds = [b"gauge", authority.key().as_ref()],
        bump
    )]
    pub gauge: AccountLoader<'info, Gauge>,

    #[account(
        init,
        payer = authority,
        space = 8 + std::mem::size_of::<PackedGauge>(),
        seeds = [b"packed", authority.key().as_ref()],
        bump
    )]
    pub packed_gauge: AccountLoader<'info, PackedGauge>,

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

#[account]
#[derive(InitSpace)]
pub struct Note {
    pub counter: Pubkey,
    #[max_len(32)]
    pub text: String,
}

/// Zero-copy account with C layout and implicit padding between fields (the
/// field order is chosen so the compiler inserts padding). `zero_copy(unsafe)`
/// skips bytemuck's derive, which rejects padding; without an explicit
/// `#[repr]` it would default to `repr(Rust, packed)`.
#[account(zero_copy(unsafe))]
#[repr(C)]
pub struct Gauge {
    pub kind: u8,
    pub big: u128,
    pub flags: u16,
    pub total: u64,
    pub owner: Pubkey,
    pub samples: [u32; 5],
    pub last: i64,
}

/// Zero-copy account with C field order and no padding.
#[account(zero_copy(unsafe))]
#[repr(C, packed)]
pub struct PackedGauge {
    pub kind: u8,
    pub total: u64,
    pub owner: Pubkey,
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
