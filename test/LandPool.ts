import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { network } from "hardhat";

// Reusable fresh deployment. Only call after implementing token/funding TODOs.
export async function deployEmptyFixture(bindTokens = true) {
  const connection = await network.connect();
  const { ethers } = connection;
  const [admin, other] = await ethers.getSigners();
  const usdc = await ethers.deployContract("MockUSDC", [admin.address]);
  const land = await ethers.deployContract("LandToken", [admin.address]);
  await Promise.all([usdc.waitForDeployment(), land.waitForDeployment()]);
  const pool = await ethers.deployContract("LandPool", [await usdc.getAddress(), await land.getAddress(), admin.address]);
  await pool.waitForDeployment();
  const poolAddress = await pool.getAddress();
  if (bindTokens) {
    await (await usdc.setPool(poolAddress)).wait();
    await (await land.setPool(poolAddress)).wait();
  }
  // Close connection in your test's finally block: await connection.close().
  return { connection, ethers, admin, other, usdc, land, pool, poolAddress };
}

// Use the empty fixture for initialization/permission tests, this one for trades.
export async function deployFundedFixture() {
  const fixture = await deployEmptyFixture();
  try {
    await (await fixture.pool.initializeLiquidity()).wait();
    await (await fixture.pool.requestUsdc(100_000_000n)).wait();
    return fixture;
  } catch (error) {
    await fixture.connection.close();
    throw error;
  }
}

describe("LandPool", () => {
  // TODO(student): replace each it.todo with an async test and real assertions.
  // Use node:assert/strict; assert.rejects for reverts; use bigint balances.
  it("starts with zero supplies and balances, Year 0, and the correct decimals", async () => {
    const { connection, admin, usdc, land, pool, poolAddress } = await deployEmptyFixture();
    try {
      assert.equal(await usdc.decimals(), 6n);
      assert.equal(await land.decimals(), 0n);
      assert.equal(await pool.currentYear(), 0n);
      assert.equal(await pool.liquidityInitialized(), false);
      for (const token of [usdc, land]) {
        assert.equal(await token.totalSupply(), 0n);
        assert.equal(await token.balanceOf(admin.address), 0n);
        assert.equal(await token.balanceOf(poolAddress), 0n);
        assert.equal(await token.supplyMinted(), false);
      }
    } finally {
      await connection.close();
    }
  });

  it("validates constructor addresses and restricts one-time pool binding", async () => {
    const { connection, ethers, admin, other, usdc, land, poolAddress } = await deployEmptyFixture(false);
    try {
      const zero = ethers.ZeroAddress;
      const usdcAddress = await usdc.getAddress();
      const landAddress = await land.getAddress();
      await assert.rejects(ethers.deployContract("MockUSDC", [zero]), /InvalidAdmin/);
      await assert.rejects(ethers.deployContract("LandToken", [zero]), /InvalidAdmin/);
      for (const args of [
        [zero, landAddress, admin.address],
        [usdcAddress, zero, admin.address],
        [usdcAddress, landAddress, zero],
        [usdcAddress, usdcAddress, admin.address],
      ]) {
        await assert.rejects(ethers.deployContract("LandPool", args), /InvalidAddresses/);
      }
      for (const token of [usdc, land]) {
        await assert.rejects(token.connect(other).setPool(poolAddress), /Unauthorized/);
        await assert.rejects(token.setPool(zero), /InvalidPool/);
        await assert.rejects(token.setPool(other.address), /InvalidPool/);
        await (await token.setPool(poolAddress)).wait();
        assert.equal(await token.pool(), poolAddress);
        await assert.rejects(token.setPool(poolAddress), /PoolAlreadySet/);
      }
    } finally {
      await connection.close();
    }
  });

  it("allows only the configured pool to mint each fixed supply once", async () => {
    const { connection, ethers, other, usdc, land, poolAddress } = await deployEmptyFixture();
    try {
      await ethers.provider.send("hardhat_setBalance", [poolAddress, "0xDE0B6B3A7640000"]);
      const poolSigner = await ethers.getImpersonatedSigner(poolAddress);
      for (const [token, supply] of [[usdc, 1_000_000_000n], [land, 100n]] as const) {
        await assert.rejects(token.mintInitialSupply(), /Unauthorized/);
        await assert.rejects(token.connect(other).mintInitialSupply(), /Unauthorized/);
        await (await token.connect(poolSigner).mintInitialSupply()).wait();
        assert.equal(await token.totalSupply(), supply);
        assert.equal(await token.balanceOf(poolAddress), supply);
        assert.equal(await token.supplyMinted(), true);
        await assert.rejects(token.connect(poolSigner).mintInitialSupply(), /SupplyAlreadyMinted/);
        assert.equal(await token.totalSupply(), supply);
      }
    } finally {
      await connection.close();
    }
  });

  it("lets only the admin initialize once and sends both supplies to the pool", async () => {
    const { connection, admin, other, usdc, land, pool, poolAddress } = await deployEmptyFixture();
    try {
      await assert.rejects(pool.connect(other).initializeLiquidity(), /Unauthorized/);
      await (await pool.initializeLiquidity()).wait();
      assert.equal(await pool.liquidityInitialized(), true);
      assert.equal(await usdc.balanceOf(poolAddress), 1_000_000_000n);
      assert.equal(await land.balanceOf(poolAddress), 100n);
      assert.equal(await usdc.balanceOf(admin.address), 0n);
      assert.equal(await land.balanceOf(admin.address), 0n);
      await assert.rejects(pool.initializeLiquidity(), /LiquidityAlreadyInitialized/);
    } finally {
      await connection.close();
    }
  });

  it("rolls back both supplies and the initialization flag if either mint fails", async () => {
    const { connection, usdc, land, pool, poolAddress } = await deployEmptyFixture(false);
    try {
      for (const tokenToBind of [usdc, land]) {
        await assert.rejects(pool.initializeLiquidity(), /Unauthorized/);
        assert.equal(await pool.liquidityInitialized(), false);
        for (const token of [usdc, land]) {
          assert.equal(await token.totalSupply(), 0n);
          assert.equal(await token.balanceOf(poolAddress), 0n);
          assert.equal(await token.supplyMinted(), false);
        }
        await (await tokenToBind.setPool(poolAddress)).wait();
      }
      await (await pool.initializeLiquidity()).wait();
      assert.equal(await pool.liquidityInitialized(), true);
    } finally {
      await connection.close();
    }
  });
  it.todo("requesting 100 USDC leaves wallet 100/0 and pool 900/100 without changing total supply");
  it.todo("requests transfer exactly the input, including 0.000001 USDC; repeat requests work in either year");
  it.todo("rejects zero/excess reserve requests, non-admin requests, and requests before initialization");
  it.todo("allows requesting exactly the available reserve; a later request fails without changing balances");
  it.todo("buys 20 LAND after approving 20 * 10**6 USDC; asserts all four balances");
  it.todo("rejects zero trades, insufficient approvals, insufficient wallet balances and pool reserves");
  it.todo("failed buys AND sells leave every wallet/pool token balance unchanged");
  it.todo("only admin advances once: year 5 and price 5 * 10**6; token balances unchanged");
  it.todo("rejects selling at Year 0, buying at Year 5, and all trades/advancement before initialization");
  it.todo("sells 20 LAND after approval: wallet 180 USDC/0 LAND; pool 820 USDC/100 LAND");
});
