const button = document.querySelector('#copy');
button.onclick = async () => {
  const email = document.querySelector('#email');
  try {
    await navigator.clipboard.writeText(email.textContent);
    button.textContent = 'Copied';
  } catch {
    const range = document.createRange();
    range.selectNodeContents(email);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    button.textContent = document.execCommand('copy') ? 'Copied' : 'Select and copy';
  }
  setTimeout(() => button.textContent = 'Copy email', 2400);
};
