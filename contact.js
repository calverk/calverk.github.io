for(const [id,target] of [['copy','email'],['copyTemplate','template']]){
 document.getElementById(id).onclick=async()=>{
  const feedback=document.querySelector('#feedback'),node=document.getElementById(target);
  try{
   await navigator.clipboard.writeText(node.textContent);
   feedback.textContent=target==='email'?'Email copied':'Template copied';
  }catch{
   getSelection().selectAllChildren(node);
   feedback.textContent='Text selected. Copy manually.';
  }
 };
}
